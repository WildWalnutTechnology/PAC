import { trackDesktopSubmission, trackSubmission } from "../submissionAnalytics";
import { serverIconId, availableServerName, matchesServer } from "./connectorStatus.logic";
import {
  CAPABILITY_PACKS,
  MCP_SERVER_PRESETS,
  mcpServerFromPreset,
  TOOLKIT,
  TOOLS,
  type McpOAuthConfig,
  type McpOAuthSession,
  type McpPresetCategory,
  type McpServerAdd,
  type McpServerDetail,
  type McpServerInfo,
  type McpServerPreset,
  type McpServerPreview,
  type ToolInfo,
} from "@t3tools/pac-contracts";
import { part, plural, msg, T, useGT, useLocale, useMessages } from "gt-react";
import {
  ChevronRightIcon,
  ExternalLinkIcon,
  KeyRoundIcon,
  LockKeyholeIcon,
  MessageSquareIcon,
  PlusIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PacMorphIcon } from "~/pac/PacMorphIcon";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";

import { PacSearchInput } from "../PacSearchInput";
import { isPacApiError } from "../api";
import { pacBridge } from "../account/pacAccountStore";
import { DiscoverButton } from "../memory/DiscoverButton";
import { usePacCompact } from "../shell/pacPhone";
import { PAC_NAVIGATION_REUSE_MS } from "../cache/pacCache";
import { usePacApi, usePacComputer, usePacResource } from "../usePacApi";
import { HarnessMcpServers } from "./HarnessAdded";
import {
  PhoneConnectorDetail,
  PhoneConnectorDialog,
  PhoneConnectorIdentity,
  PhoneConnectorList,
  PhoneConnectorReview,
  PhoneConnectorToolbar,
  PhoneMarketToolReview,
} from "./PhoneConnectors";
import {
  CatalogCard,
  CatalogChips,
  CatalogSection,
  ConnectedStack,
  ConnectorIcon,
} from "./ConnectorCatalog";
import {
  CATALOG_CATEGORIES,
  catalogSections,
  categoryCounts,
  recommendedPresets,
  type CatalogFilter,
} from "./connectorCatalog.logic";
import {
  builtinToolGroups,
  connectorRows,
  matchesQuery,
  mcpToolDisplay,
  toolsOfServer,
  type ConnectorRow,
} from "./data.logic";
import type { PacSettingsPageProps } from "./index";
import {
  CopyPillButton,
  Segmented,
  InlineError,
  PacSelect,
  PillButton,
  ScopeTag,
  SettingsBlock,
  SettingsLine,
  SettingsPageBody,
  StatusText,
} from "./ui";

/** 连接器: third-party MCP servers (08 · 8.6) and every tool Agents can reach through PAC. */
/** The presets' one-liners, translated here; the contract keeps them in English. */
const PRESET_DESCRIPTIONS: Readonly<Record<string, string>> = {
  "capital-com-mcp": msg("Connect a demo account to explore markets. Trading is disabled."),
  notion: msg("Read and write pages and databases."),
  linear: msg("Manage issues and projects."),
  atlassian: msg("Search and update Jira issues and Confluence pages."),
  slack: msg("Read channel messages and post for you."),
  monday: msg("Read and update boards and items."),
  clickup: msg("Manage tasks, lists and docs."),
  airtable: msg("Read and write bases, tables and records."),
  todoist: msg("Read and add tasks and projects."),
  granola: msg("Search your meeting notes."),
  canva: msg("Find, create and export designs."),
  gamma: msg("Create presentations, documents and pages."),
  zapier: msg("Run actions in the apps you set up in Zapier."),
  "zoho-mail": msg("Read, search and draft your mail."),
  "zoho-crm": msg("Find contacts, companies and deals."),
  "zoho-desk": msg("Manage support tickets and customer conversations."),
  "zoho-books": msg("Review invoices, payments and financial reports."),
  gmail: msg("Read, search and draft your mail."),
  "google-calendar": msg("Read your schedule and add events."),
  "google-drive": msg("Search, read and create files."),
  github: msg("Read and write repositories, issues and pull requests."),
  gitlab: msg("Read projects, issues and merge requests."),
  sentry: msg("Look into errors, issues and releases."),
  vercel: msg("See projects, deployments and logs."),
  netlify: msg("Create, deploy and manage sites."),
  cloudflare: msg("Manage Workers, DNS, storage and more."),
  supabase: msg("Query databases and manage projects."),
  neon: msg("Manage Postgres projects, branches and queries."),
  posthog: msg("Query product analytics, flags and errors."),
  huggingface: msg("Search models, datasets, papers and Spaces."),
  stripe: msg("Look up customers, payments and invoices."),
  paypal: msg("Invoices, orders, payments and disputes."),
  square: msg("Payments, orders, catalog and customers."),
  intercom: msg("Search conversations and contacts."),
  webflow: msg("Edit sites, pages and CMS content."),
  wix: msg("Manage sites, stores and bookings."),
  exa: msg("Search the web and read pages."),
  context7: msg("Up-to-date docs for libraries and frameworks."),
  deepwiki: msg("Ask questions about public GitHub repositories."),
  "microsoft-learn": msg("Search Microsoft's official documentation."),
  basecamp: msg("Read and update projects, to-dos and messages."),
  dropbox: msg("Search, read and share your files."),
  shortcut: msg("Manage stories, epics and iterations."),
  productboard: msg("Read feedback, features and roadmaps."),
  calendly: msg("See event types and booked meetings."),
  "cal-com": msg("Check availability and book meetings."),
  fireflies: msg("Search meeting transcripts and summaries."),
  tldv: msg("Find meetings, transcripts and highlights."),
  jotform: msg("Create forms and read submissions."),
  tally: msg("Create forms and read responses."),
  make: msg("Run and manage your Make scenarios."),
  pipedream: msg("Use thousands of app actions through Pipedream."),
  figma: msg("Read files, frames and layout for building designs."),
  miro: msg("Read and create boards, stickies and diagrams."),
  lucid: msg("Find and create Lucidchart diagrams."),
  framer: msg("Edit Framer sites and CMS content."),
  excalidraw: msg("Draw hand-drawn style diagrams."),
  heygen: msg("Make videos with AI avatars."),
  vimeo: msg("Manage and search your videos."),
  lovable: msg("Build and change apps in Lovable."),
  prisma: msg("Create and manage Prisma Postgres databases."),
  railway: msg("Deploy services and read logs."),
  digitalocean: msg("Manage apps, droplets and databases."),
  postman: msg("Work with collections, APIs and environments."),
  buildkite: msg("See pipelines, builds and job logs."),
  semgrep: msg("Scan code for security issues."),
  jam: msg("Read bug reports with logs and recordings."),
  replicate: msg("Run open-source AI models."),
  sanity: msg("Query and edit structured content."),
  contentful: msg("Manage entries, assets and content types."),
  launchdarkly: msg("Manage feature flags."),
  mixpanel: msg("Query events, funnels and retention."),
  amplitude: msg("Query charts, cohorts and experiments."),
  grafana: msg("Search dashboards, metrics and logs."),
  honeycomb: msg("Query traces and observability data."),
  axiom: msg("Query logs and events."),
  attio: msg("Read and update CRM records."),
  close: msg("Work with leads, contacts and deals."),
  apollo: msg("Find people and companies, manage sequences."),
  klaviyo: msg("Read campaigns, flows and audiences."),
  resend: msg("Send email and manage audiences."),
  mercury: msg("See accounts, balances and transactions."),
  ramp: msg("Look up spend, cards and bills."),
  coingecko: msg("Crypto prices, market caps and volume."),
  tavily: msg("Search the web and extract pages."),
  "brave-search": msg("Search the web, news, images and videos."),
  perplexity: msg("Search and research with cited answers."),
  firecrawl: msg("Scrape, crawl and search websites."),
  apify: msg("Run web scrapers and automation actors."),
  "aws-knowledge": msg("Search AWS documentation and guidance."),
  "cloudflare-docs": msg("Search Cloudflare's documentation."),
  kiwi: msg("Search flights and fares."),
  amap: msg("Places, routes and weather in China."),
  "baidu-map": msg("Places, routes and geocoding in China."),
  "google-docs": msg("Read and edit Google documents."),
  "google-sheets": msg("Analyze data and update spreadsheets."),
  "google-slides": msg("Read and build presentations."),
  "google-tasks": msg("Review your task lists and update tasks."),
  "google-chat": msg("Find conversations and send messages in spaces."),
  "google-contacts": msg("Look up contacts and directory entries."),
  "google-maps": msg("Find places, routes and travel times."),
  instacart: msg("Find groceries and turn recipes into shopping lists."),
  elevenlabs: msg("Generate speech, music and sound effects."),
  tripo: msg("Generate and edit 3D models from images or text."),
  kling: msg("Create images and videos from prompts."),
  mobbin: msg("Search app screens and user flows."),
  braze: msg("Review campaigns, audiences and engagement."),
  "braze-eu": msg("Review campaigns, audiences and engagement."),
  hubspot: msg("Find contacts, companies and deals."),
  asana: msg("Plan projects, assign tasks and track progress."),
  trello: msg("Manage boards, lists and cards."),
  mailchimp: msg("Manage email campaigns and audiences."),
  buffer: msg("Schedule posts and review social media performance."),
  typeform: msg("Build forms and analyze responses."),
  xero: msg("Review invoices, payments and financial reports."),
};

const PRESET_TITLES: Readonly<Record<string, string>> = {
  "google-calendar": msg("Google Calendar"),
  "google-drive": msg("Google Drive"),
  "brave-search": msg("Brave Search"),
  "aws-knowledge": msg("AWS Knowledge"),
  "cloudflare-docs": msg("Cloudflare Docs"),
  amap: msg("AMap"),
  "baidu-map": msg("Baidu Maps"),
  "google-docs": msg("Google Docs"),
  "google-sheets": msg("Google Sheets"),
  "google-slides": msg("Google Slides"),
  "google-tasks": msg("Google Tasks"),
  "google-chat": msg("Google Chat"),
  "google-contacts": msg("Google Contacts"),
  "google-maps": msg("Google Maps"),
};

const CATEGORY_TITLES: Readonly<Record<McpPresetCategory, string>> = {
  work: msg("Work and teams"),
  google: msg("Google"),
  design: msg("Design and media"),
  dev: msg("Development"),
  data: msg("Data and monitoring"),
  business: msg("Business"),
  finance: msg("Payments and finance"),
  knowledge: msg("Search and docs"),
  life: msg("Travel and maps"),
};

type Adding =
  | { readonly kind: "preset"; readonly preset: McpServerPreset }
  | { readonly kind: "custom"; readonly publicServer?: { name: string; url: string } }
  | { readonly kind: "custom-oauth"; readonly name: string; readonly url: string }
  | { readonly kind: "reauthorize"; readonly server: string; readonly title: string };

export default function ConnectorsPage(_props: PacSettingsPageProps) {
  const gt = useGT();
  const phone = usePacCompact();
  const m = useMessages();
  const { computer } = usePacComputer();
  const servers = usePacResource<{ servers: McpServerInfo[] }>(TOOLKIT.servers, {
    reuseMs: PAC_NAVIGATION_REUSE_MS,
  });
  const tools = usePacResource<{ tools: ToolInfo[] }>(TOOLS.list);
  const [query, setQuery] = useState("");
  const scrollTop = useRef<HTMLDivElement>(null);
  const [adding, setAdding] = useState<Adding | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState<CatalogFilter>("all");
  const list = (servers.data?.servers ?? []).map((server) => {
    if (!phone || server.enabledToolCount !== undefined || !tools.data) return server;
    // Older ACO versions only send the total. Do not infer a count from a partial response.
    const members = toolsOfServer(tools.data.tools, server.name);
    return members.length === server.toolCount
      ? { ...server, enabledToolCount: members.filter((tool) => tool.enabled).length }
      : server;
  });
  const localize = useLocalizedPreset();
  const localPresets = MCP_SERVER_PRESETS.map(localize);
  const allRows = connectorRows(list, localPresets).map((row, index): ConnectorRow => {
    // A healthy endpoint alone doesn't confirm that this computer permits any tools.
    if (phone && row.state === "connected" && list[index]?.enabledToolCount === undefined) {
      return { ...row, state: "checking", tone: "off" };
    }
    return row;
  });
  const rows = allRows.filter((row) => matchesQuery(query, row.title, row.name, row.description));
  const configured = new Map(
    allRows.flatMap((row) => (row.presetId ? [[row.presetId, row] as const] : [])),
  );
  const connectedIds = new Set(configured.keys());
  const searching = query.trim().length > 0;
  const presets = localPresets.filter((preset) =>
    matchesQuery(query, preset.title, preset.id, preset.description),
  );
  const sections = catalogSections(presets, filter, searching);
  const recommended =
    filter === "all" && !searching ? recommendedPresets(localPresets, connectedIds) : [];
  const counts = categoryCounts(localPresets);
  const chipOptions: { value: CatalogFilter; label: string }[] = [
    { value: "all", label: gt({ context: "every connector category" })`All` },
    ...(list.length > 0
      ? [{ value: "connected" as const, label: `${gt`Configured`} · ${list.length}` }]
      : []),
    ...CATALOG_CATEGORIES.filter((category) => counts[category] > 0).map((category) => ({
      value: category,
      label: m(CATEGORY_TITLES[category]),
    })),
  ];
  const showConnected = filter === "all" || filter === "connected";
  const pickFilter = (next: CatalogFilter) => {
    setFilter(next);
    scrollTop.current?.scrollIntoView({ block: "nearest" });
  };
  const reload = () => {
    servers.reload();
    tools.reload();
  };
  const stateLabel: Record<ConnectorRow["state"], string> = {
    connected: gt`Connected`,
    down: gt`Unreachable`,
    pending: phone ? gt`Review required` : gt`Needs your review`,
    removing: gt`Being removed`,
    checking: gt`Checking`,
    inactive: gt`Needs attention`,
    signin: gt`Sign in again`,
  };
  const howItConnects = (preset: McpServerPreset) =>
    preset.connect.transport === "oauth"
      ? gt`Sign in`
      : preset.connect.transport === "stdio" && preset.connect.credentials
        ? gt`API key`
        : preset.secret
          ? gt`Token`
          : gt`No sign-in`;
  const presetCard = (preset: McpServerPreset) => (
    <CatalogCard
      key={preset.id}
      preset={preset}
      connected={configured.get(preset.id)?.state === "connected"}
      manage={configured.has(preset.id)}
      hint={howItConnects(preset)}
      onConnect={() => {
        const registered = configured.get(preset.id);
        if (registered) {
          setOpen(registered.name);
          pickFilter("connected");
          return;
        }
        setAdding({
          kind: "preset",
          preset: { ...preset, id: availableServerName(preset.id, list) },
        });
      }}
    />
  );

  const dialogs =
    adding?.kind === "reauthorize" ? (
      <OAuthDialog
        reauthorize={adding.server}
        server={list.find((server) => server.name === adding.server)}
        title={adding.title}
        onClose={() => setAdding(null)}
        onAdded={() => {
          setAdding(null);
          reload();
        }}
      />
    ) : adding?.kind === "preset" && adding.preset.connect.transport === "oauth" ? (
      <OAuthDialog
        preset={adding.preset}
        title={adding.preset.title}
        onClose={() => setAdding(null)}
        onAdded={() => {
          setAdding(null);
          reload();
        }}
      />
    ) : adding?.kind === "custom-oauth" ? (
      <OAuthDialog
        custom={{ name: adding.name, url: adding.url }}
        onPublic={() =>
          setAdding({ kind: "custom", publicServer: { name: adding.name, url: adding.url } })
        }
        title={adding.name}
        onClose={() => setAdding(null)}
        onAdded={() => {
          setAdding(null);
          reload();
        }}
      />
    ) : adding !== null ? (
      <AddServerDialog
        preset={adding.kind === "preset" ? adding.preset : null}
        publicServer={adding.kind === "custom" ? adding.publicServer : undefined}
        onSignIn={(server) => setAdding({ kind: "custom-oauth", ...server })}
        onClose={() => setAdding(null)}
        onAdded={() => {
          setAdding(null);
          reload();
        }}
      />
    ) : null;
  if (phone) {
    const row = allRows.find((item) => item.name === open);
    const active = list.find((item) => item.name === open);
    const signIn = (selected: ConnectorRow) => {
      setOpen(null);
      setAdding({ kind: "reauthorize", server: selected.name, title: selected.title });
    };
    const add = (preset?: McpServerPreset) => {
      if (!preset) {
        setAdding({ kind: "custom" });
        return;
      }
      const id = availableServerName(preset.id, list);
      setAdding(
        preset.connect.transport === "http" && !preset.secret
          ? { kind: "custom", publicServer: { name: id, url: preset.connect.url } }
          : { kind: "preset", preset: { ...preset, id } },
      );
    };
    return (
      <>
        <PhoneConnectorList
          rows={allRows}
          presets={localPresets}
          labels={stateLabel}
          loading={servers.loading && !servers.data}
          error={servers.error}
          retry={reload}
          query={query}
          search={setQuery}
          manage={setOpen}
          add={add}
          signIn={signIn}
        >
          <HarnessMcpServers pacNames={new Set(list.map((server) => server.name))} query={query} />
          <BuiltinTools tools={tools.data?.tools ?? []} onChanged={tools.reload} />
        </PhoneConnectorList>
        {row && active && (
          <ServerDetail
            key={row.name}
            name={row.name}
            tools={toolsOfServer(tools.data?.tools ?? [], row.name)}
            onChanged={reload}
            phone={{
              row,
              server: active,
              status: stateLabel[row.state],
              signIn: () => signIn(row),
              close: () => setOpen(null),
              loading: tools.loading && !tools.data,
              error: tools.error,
            }}
          />
        )}
        {dialogs}
      </>
    );
  }
  return (
    <SettingsPageBody
      title={gt`Connectors`}
      tag={<ScopeTag scope="computer" computer={computer} />}
      description={gt`Once you connect an outside service, Agents on this computer can read and write it.`}
      actions={
        <>
          <ConnectedStack
            items={allRows
              .filter((row) => row.state === "connected")
              .map((row) => ({ id: serverIconId(row.name, row.presetId), title: row.title }))}
            onClick={() => pickFilter("connected")}
          />
          <DiscoverButton kind="mcp" />
          <PillButton tone="ghost" onClick={() => setAdding({ kind: "custom" })}>
            <PlusIcon />
            <T>Add custom MCP</T>
          </PillButton>
        </>
      }
    >
      <div ref={scrollTop} className="flex scroll-mt-4 flex-col gap-4">
        <PacSearchInput
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={gt`Search connectors`}
        />
        <CatalogChips value={filter} options={chipOptions} onChange={pickFilter} />
      </div>
      {showConnected && (list.length > 0 || filter === "connected") ? (
        <SettingsBlock title={`${gt`Configured`} · ${rows.length}`}>
          {rows.map((row) => (
            <div key={row.name} className="border-b border-foreground/6">
              <SettingsLine
                className="border-b-0"
                leading={
                  <ConnectorIcon id={serverIconId(row.name, row.presetId)} title={row.title} />
                }
                title={row.title}
                description={`${row.description} · ${gt`${plural({ count: row.toolCount }, { one: part`${{ count: row.toolCount }} tool`, other: part`${{ count: row.toolCount }} tools` })}`}`}
                control={
                  <>
                    <StatusText tone={row.tone}>{stateLabel[row.state]}</StatusText>
                    {row.state === "signin" ? (
                      <PillButton
                        onClick={() =>
                          setAdding({ kind: "reauthorize", server: row.name, title: row.title })
                        }
                      >
                        <T>Sign in</T>
                      </PillButton>
                    ) : null}
                    <PillButton
                      tone="ghost"
                      onClick={() => setOpen(open === row.name ? null : row.name)}
                    >
                      <T>Manage</T>
                      <PacMorphIcon name={open === row.name ? "down" : "right"} />
                    </PillButton>
                  </>
                }
              />
              {open === row.name ? (
                <ServerDetail
                  name={row.name}
                  tools={toolsOfServer(tools.data?.tools ?? [], row.name)}
                  onChanged={reload}
                />
              ) : null}
            </div>
          ))}
          {servers.data && rows.length === 0 ? (
            <SettingsLine
              title={
                searching ? gt`No connected services match your search` : gt`Nothing connected yet`
              }
              description={
                searching
                  ? undefined
                  : gt`Pick a service from the catalog below, or add a custom MCP server.`
              }
              control={
                searching ? null : (
                  <PillButton tone="ghost" onClick={() => pickFilter("all")}>
                    <T>Browse connectors</T>
                  </PillButton>
                )
              }
            />
          ) : null}
          <InlineError error={servers.error} />
        </SettingsBlock>
      ) : null}

      {showConnected ? (
        <HarnessMcpServers pacNames={new Set(list.map((server) => server.name))} query={query} />
      ) : null}

      {recommended.length > 0 ? (
        <CatalogSection title={gt`Recommended for you`}>
          {recommended.map(presetCard)}
        </CatalogSection>
      ) : null}

      {sections.map((section) => (
        <CatalogSection
          key={section.category}
          title={m(CATEGORY_TITLES[section.category])}
          hidden={section.total > section.presets.length ? section.total : undefined}
          onShowAll={() => pickFilter(section.category)}
        >
          {section.presets.map(presetCard)}
        </CatalogSection>
      ))}

      {filter !== "connected" && sections.length === 0 ? (
        <SettingsLine
          title={gt`No connector matches “${{ query: query.trim() }}”`}
          description={gt`Any service with an MCP server can be added by its address.`}
          control={
            <PillButton tone="ghost" onClick={() => setAdding({ kind: "custom" })}>
              <PlusIcon />
              <T>Add custom MCP</T>
            </PillButton>
          }
        />
      ) : null}

      <BuiltinTools tools={tools.data?.tools ?? []} onChanged={tools.reload} />

      {dialogs}
    </SettingsPageBody>
  );
}

function useApprovalOptions() {
  const gt = useGT();
  return [
    { value: "never" as const, label: gt`Don't ask` },
    { value: "by-policy" as const, label: gt`Follow the session` },
    { value: "always" as const, label: gt`Ask every time` },
  ];
}

export type ConnectorToolFilter = "all" | "read" | "write";

function useConnectorToolName(presetId?: string) {
  const gt = useGT();
  return ({ shortName, label }: ReturnType<typeof mcpToolDisplay>) => {
    if (presetId === "github") {
      if (shortName === "create_issue") return gt`Create an issue`;
      if (shortName === "add_issue_comment") return gt`Add a comment`;
    }
    if (presetId !== "deepwiki") return label;
    switch (shortName) {
      case "read_wiki_structure":
        return gt`List documentation pages`;
      case "read_wiki_contents":
        return gt`Read documentation`;
      case "ask_question":
      case "ask_wiki_question":
        return gt`Ask about a repository`;
      default:
        return label;
    }
  };
}

export function useConnectorToolFilter(tools: readonly ToolInfo[], presetId?: string) {
  const localized = useConnectorToolName(presetId);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ConnectorToolFilter>("all");
  const visible = tools.filter((tool) => {
    if (filter !== "all" && (filter === "read") !== tool.readOnly) return false;
    const display = tool.source === "mcp" ? mcpToolDisplay(tool) : null;
    return matchesQuery(
      query,
      tool.name,
      display && presetId ? localized(display) : undefined,
      display?.label ?? tool.name.replaceAll("_", " "),
      display?.description ?? tool.description,
    );
  });
  return { query, setQuery, filter, setFilter, visible };
}

export function ConnectorToolsToolbar(props: {
  readonly total: number;
  readonly filter: ConnectorToolFilter;
  readonly onFilterChange: (value: ConnectorToolFilter) => void;
  readonly query: string;
  readonly onQueryChange: (value: string) => void;
}) {
  const gt = useGT();
  const phone = usePacCompact();
  if (props.total === 0) return null;
  if (phone) return <PhoneConnectorToolbar {...props} />;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Segmented
        label={gt`Tools`}
        value={props.filter}
        onChange={props.onFilterChange}
        options={[
          {
            value: "all",
            label: (
              <>
                {gt`All`}
                <span className="ml-1.5 text-xs tabular-nums opacity-75">{props.total}</span>
              </>
            ),
          },
          { value: "read", label: gt`Read only` },
          { value: "write", label: gt`Can write` },
        ]}
      />
      <PacSearchInput
        className="min-w-36 flex-1 sm:max-w-56"
        type="search"
        aria-label={gt`Search tools`}
        value={props.query}
        onChange={(event) => props.onQueryChange(event.target.value)}
        onClear={() => props.onQueryChange("")}
      />
    </div>
  );
}

export function ConnectorToolsList(props: {
  readonly presetId?: string | undefined;
  readonly tools: readonly ToolInfo[];
  readonly total: number;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const phone = usePacCompact();
  const localized = useConnectorToolName(props.presetId);
  return (
    <div
      className={phone ? undefined : "divide-y divide-foreground/8"}
      data-connector-tools={phone ? "" : undefined}
    >
      {props.tools.map((tool) => (
        <ToolRow
          key={tool.name}
          tool={tool}
          onChanged={props.onChanged}
          phoneLabel={phone ? localized(mcpToolDisplay(tool)) : undefined}
          phoneIcon={phone ? props.presetId : undefined}
        />
      ))}
      {!props.tools.length && (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {props.total ? gt`No results found` : gt`No tools available`}
        </p>
      )}
    </div>
  );
}

function ToolRow(props: {
  readonly tool: ToolInfo;
  readonly onChanged: () => void;
  readonly phoneLabel?: string | undefined;
  readonly phoneIcon?: string | undefined;
}) {
  const gt = useGT();
  const api = usePacApi();
  const approvals = useApprovalOptions();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const { tool } = props;
  const save = async (request: Promise<unknown>) => {
    setError(null);
    setBusy(true);
    try {
      await request;
      props.onChanged();
    } catch (cause) {
      setError(cause);
    }
    setBusy(false);
  };
  const update = (body: { enabled?: boolean; approval?: ToolInfo["approval"] }) => {
    if (api) void save(api.put(TOOLS.policy(tool.name), body));
  };
  const approval =
    tool.state === "pending" ? (
      <PillButton
        disabled={!api || busy}
        onClick={() => api && void save(api.post(TOOLKIT.confirm(tool.name), {}))}
      >
        {tool.pendingReason === "changed" ? <T>Review change · accept</T> : <T>Accept</T>}
      </PillButton>
    ) : props.phoneLabel !== undefined ? (
      <div
        data-connector-approval=""
        role="group"
        aria-label={gt`Approval for ${{ tool: tool.name }}`}
      >
        {approvals.map(({ value, label }) => (
          <button
            type="button"
            key={value}
            disabled={!api || busy}
            aria-pressed={value === tool.approval}
            onClick={() => update({ approval: value })}
          >
            {label}
          </button>
        ))}
      </div>
    ) : (
      <PacSelect
        label={gt`Approval for ${{ tool: tool.name }}`}
        width={150}
        value={tool.approval}
        options={approvals}
        disabled={!api || busy}
        onChange={(approval) => update({ approval })}
      />
    );
  const toggle = (
    <Switch
      size="pac"
      checked={tool.enabled}
      disabled={!api || busy}
      onCheckedChange={(enabled) => update({ enabled })}
      aria-label={gt`Enable ${{ tool: tool.name }}`}
    />
  );
  if (tool.source !== "mcp" && props.phoneLabel === undefined)
    return (
      <div className="flex items-center gap-3 py-2">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-mono text-xs text-foreground">{tool.name}</span>
          <span className="break-words text-sm leading-5.5 text-muted-foreground">
            {tool.description}
          </span>
          <InlineError error={error} />
        </div>
        {approval}
        {toggle}
      </div>
    );
  const { shortName, label, description } = mcpToolDisplay(tool);
  return (
    <div
      className="@container"
      data-connector-tool={props.phoneLabel !== undefined ? "" : undefined}
      data-connector-expanded={props.phoneLabel !== undefined && expanded ? "" : undefined}
    >
      {props.phoneLabel !== undefined ? (
        <div data-connector-tool-line="">
          {expanded && props.phoneIcon && (
            <ConnectorIcon id={props.phoneIcon} title={props.phoneIcon} size="lg" />
          )}
          {!expanded && props.phoneIcon === "github" && shortName === "add_issue_comment" && (
            <MessageSquareIcon size={22} className="ml-4 shrink-0" />
          )}
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={shortName}
            onClick={() => setExpanded(!expanded)}
          >
            <strong>{props.phoneLabel}</strong>
            <code>{shortName}</code>
          </button>
          {!expanded && <small>{tool.readOnly ? gt`Read only` : gt`Can write`}</small>}
          {toggle}
        </div>
      ) : (
        <div className="flex items-center gap-3">
          <button
            type="button"
            className="group flex min-w-0 flex-1 items-center gap-2 rounded-lg py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
            aria-expanded={expanded}
            aria-label={shortName}
            onClick={() => setExpanded(!expanded)}
          >
            <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground group-hover:text-foreground group-aria-expanded:rotate-90" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold first-letter:uppercase">
                {label}
              </span>
              {!expanded && (
                <span className="mt-1 block truncate text-pac-sm text-muted-foreground">
                  {description}
                </span>
              )}
            </span>
            <span className="hidden shrink-0 text-xs text-muted-foreground @[360px]:inline">
              {tool.readOnly ? gt`Read only` : gt`Can write`}
            </span>
          </button>
          {tool.state === "pending" && approval}
          {toggle}
        </div>
      )}
      {props.phoneLabel !== undefined && tool.state === "pending" && approval}
      {expanded &&
        (props.phoneLabel !== undefined ? (
          <div data-connector-policy="">
            <div>
              <strong>{tool.state === "pending" ? gt`Review required` : gt`Call approval`}</strong>
              <CopyPillButton compact text={tool.name} />
            </div>
            {tool.state !== "pending" && approval}
            <p>{description}</p>
          </div>
        ) : (
          <div className="mb-3 flex flex-col gap-3 rounded-xl bg-foreground/[.04] p-3 text-pac-sm">
            <div className="flex items-center gap-2">
              <code className="min-w-0 select-text text-xs wrap-anywhere">{tool.name}</code>
              <CopyPillButton compact text={tool.name} />
            </div>
            {tool.state !== "pending" && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{gt`Call approval`}</span>
                {approval}
              </div>
            )}
            <p className="select-text leading-5 whitespace-pre-wrap text-muted-foreground wrap-anywhere">
              {description}
            </p>
          </div>
        ))}
      <InlineError error={error} />
    </div>
  );
}

function ServerDetail(props: {
  readonly name: string;
  readonly phone?: {
    row: ConnectorRow;
    server: McpServerInfo;
    status: string;
    signIn: () => void;
    close: () => void;
    loading: boolean;
    error: unknown;
  };
  readonly tools: ReadonlyArray<ToolInfo>;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const api = usePacApi();
  const [busy, setBusy] = useState<"sync" | "remove" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const { query, setQuery, filter, setFilter, visible } = useConnectorToolFilter(
    props.tools,
    props.phone?.row.presetId,
  );
  const run = async (kind: "sync" | "remove") => {
    if (api === null) return;
    setBusy(kind);
    setError(null);
    try {
      if (kind === "sync") await api.post(TOOLKIT.sync(props.name), {});
      else {
        await api.delete(TOOLKIT.server(props.name));
        props.phone?.close();
      }
      props.onChanged();
    } catch (cause) {
      setError(cause);
    }
    setBusy(null);
  };
  const warning = (
    <>
      {CAPABILITY_PACKS.some((pack) => pack.id === props.name) ? (
        <p className="pt-1 text-sm leading-5.5 text-muted-foreground">
          {gt`Also part of a capability in the App Center, which comes with a guide for Agents. Disconnecting here leaves that capability needing repair.`}
        </p>
      ) : null}
      <p className="pt-1 text-sm leading-5.5 text-muted-foreground">
        {gt`Its token stays on this computer and never reaches a session or the call log.`}
      </p>{" "}
    </>
  );
  const toolList = (
    <>
      <ConnectorToolsToolbar
        total={props.tools.length}
        filter={filter}
        onFilterChange={setFilter}
        query={query}
        onQueryChange={setQuery}
      />
      {props.phone?.loading ? (
        <Spinner />
      ) : (
        <ConnectorToolsList
          tools={visible}
          total={props.tools.length}
          onChanged={props.onChanged}
          presetId={props.phone?.row.presetId}
        />
      )}
    </>
  );
  if (props.phone)
    return (
      <PhoneConnectorDetail
        {...props.phone}
        busy={busy}
        error={error ?? props.phone.error}
        disabled={!api}
        sync={() => void run("sync")}
        disconnect={() => void run("remove")}
        warning={warning}
      >
        {toolList}
      </PhoneConnectorDetail>
    );
  return (
    <div className="flex min-w-0 flex-col gap-2 pb-3 sm:pl-12">
      {toolList}
      <div className="flex gap-2 pt-2">
        <PillButton disabled={busy !== null} onClick={() => void run("sync")}>
          {busy === "sync" ? <Spinner size="sm" /> : null}
          <T>Sync tools</T>
        </PillButton>
        <PillButton
          tone="danger"

          disabled={busy !== null}
          onClick={() => void run("remove")}
        >
          {busy === "remove" ? <Spinner size="sm" /> : null}
          <T>Disconnect</T>
        </PillButton>
      </div>
      <InlineError error={error} />
      {warning}
    </div>
  );
}

function BuiltinTools(props: {
  readonly tools: ReadonlyArray<ToolInfo>;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const phone = usePacCompact();
  const [open, setOpen] = useState(false);
  const groups = builtinToolGroups(props.tools);
  const count = groups.reduce((sum, group) => sum + group.tools.length, 0);
  const label = {
    builtin: gt`Built in`,
    app: gt`From apps`,
    device: gt`From devices`,
  } as const;
  if (count === 0) return null;
  if (phone) {
    return groups.map((group) => (
      <section key={group.source}>
        <div data-connector-heading="">
          <h2>{label[group.source]}</h2>
          <span>{group.tools.length}</span>
        </div>
        <ConnectorToolsList
          tools={group.tools}
          total={group.tools.length}
          onChanged={props.onChanged}
        />
      </section>
    ));
  }
  return (
    <SettingsBlock
      title={gt`Pac tools · ${{ count }}`}
      action={
        <PillButton tone="ghost" onClick={() => setOpen(!open)}>
          {open ? <T>Hide</T> : <T>Show</T>}
        </PillButton>
      }
    >
      {open
        ? groups.map((group) => (
            <div key={group.source} className="flex flex-col border-b border-foreground/6 py-2">
              <span className="pb-1 text-xs font-medium text-muted-foreground">
                {label[group.source]}
              </span>
              {group.tools.map((tool) => (
                <ToolRow key={tool.name} tool={tool} onChanged={props.onChanged} />
              ))}
            </div>
          ))
        : null}
    </SettingsBlock>
  );
}

export function ToolPreviewList(props: { readonly preview: McpServerPreview }) {
  const gt = useGT();
  return (
    <div className="flex max-h-56 flex-col gap-1 overflow-y-auto rounded-lg border border-foreground/10 p-3">
      <span className="text-xs font-medium text-foreground">
        {gt`${plural({ count: props.preview.tools.length }, { one: part`${{ count: props.preview.tools.length }} tool`, other: part`${{ count: props.preview.tools.length }} tools` })}`}
      </span>
      {props.preview.tools.map((tool) => (
        <span key={tool.name} className="flex justify-between gap-2 text-xs text-muted-foreground">
          <span className="truncate font-mono">{tool.name}</span>
          <span className="shrink-0">{tool.readOnly ? gt`Read only` : gt`Can change things`}</span>
        </span>
      ))}
    </div>
  );
}

/** 先验后发: try the server and list its tools, then register only after you confirm. */
/** A preset with its title and one-liner in the language on screen. */
export function useLocalizedPreset() {
  const m = useMessages();
  return (preset: McpServerPreset): McpServerPreset => ({
    ...preset,
    title: PRESET_TITLES[preset.id] ? m(PRESET_TITLES[preset.id]!) : preset.title,
    description: PRESET_DESCRIPTIONS[preset.id]
      ? m(PRESET_DESCRIPTIONS[preset.id]!)
      : preset.description,
  });
}

type RemoteServer = { name: string; url: string };

/** Registry entries have an address, but their authentication method may be unknown. */
export function RemoteServerDialog({
  title,
  server,
  onClose,
  onAdded,
}: {
  readonly title: string;
  readonly server: RemoteServer;
  readonly onClose: () => void;
  readonly onAdded: () => void;
}) {
  const [login, signIn] = useState<RemoteServer>();
  const [publicServer, setPublic] = useState<RemoteServer>();
  if (login)
    return (
      <OAuthDialog
        custom={login}
        title={login.url === server.url ? title : (URL.parse(login.url)?.host ?? login.name)}
        onClose={onClose}
        onAdded={onAdded}
        onPublic={() => {
          setPublic(login);
          signIn(undefined);
        }}
      />
    );
  return (
    <AddServerDialog
      preset={null}
      initialServer={server}
      serviceTitle={title}
      publicServer={publicServer}
      onClose={onClose}
      onAdded={onAdded}
      onSignIn={signIn}
    />
  );
}

export function LocalServerSetup({ preset }: { readonly preset: McpServerPreset }) {
  const { connect } = preset;
  if (connect.transport !== "stdio" || connect.command !== "uvx" || connect.args[0] !== "bernstein")
    return null;
  return (
    <p className="text-pac-sm text-muted-foreground">
      <T>
        Set BERNSTEIN_AUTH_TOKEN on this computer, start uvx bernstein serve, then enter the same
        token here.
      </T>
    </p>
  );
}

export function AddServerDialog(props: {
  readonly preset: McpServerPreset | null;
  readonly publicServer?: { name: string; url: string } | undefined;
  /** A user-reviewed address. Check OAuth before falling back to a token or a public server. */
  readonly initialServer?: { name: string; url: string };
  readonly serviceTitle?: string;
  readonly onClose: () => void;
  readonly onAdded: () => void;
  /** Custom servers that ask you to sign in: continue with OAuth. */
  readonly onSignIn?: (server: RemoteServer) => void;
}) {
  const gt = useGT();
  const phone = usePacCompact();
  const localize = useLocalizedPreset();
  const api = usePacApi();
  const { preset } = props;
  const { computer } = usePacComputer();
  const [secret, setSecret] = useState("");
  const [credentials, setCredentials] = useState<Record<string, string>>({});
  const fields = preset?.connect.transport === "stdio" ? preset.connect.credentials : undefined;
  const setup = preset?.connect.transport === "stdio" ? preset.connect.setup : undefined;
  const localFields =
    setup === "nx"
      ? [{ name: "workspace", label: gt`Project folder`, placeholder: "/projects/my-workspace" }]
      : setup === "aws"
        ? [
            { name: "AWS_PROFILE", label: gt`AWS profile`, placeholder: "default" },
            { name: "AWS_REGION", label: gt`Region`, placeholder: "us-east-1" },
          ]
        : [];
  const labels = { email: gt`Email`, apiKey: gt`API key`, apiPassword: gt`API password` };
  const [custom, setCustom] = useState({
    name: "",
    url: "",
    ...props.initialServer,
    ...props.publicServer,
    token: "",
  });
  const [manualToken, setManualToken] = useState(false);
  const title =
    preset?.title ??
    (props.serviceTitle &&
      (custom.url.trim() === props.initialServer?.url
        ? props.serviceTitle
        : URL.parse(custom.url)?.host));
  const knownPublic =
    phone && !preset
      ? MCP_SERVER_PRESETS.find(
          ({ connect, secret }) =>
            !secret && connect.transport === "http" && connect.url === custom.url.trim(),
        )
      : undefined;
  const signInFirst =
    !!props.onSignIn &&
    !preset &&
    !manualToken &&
    !knownPublic &&
    custom.url.trim() !== props.publicServer?.url;
  const [review, setReview] = useState<{ request: McpServerAdd; preview: McpServerPreview } | null>(
    null,
  );
  const preview = review?.preview;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const body = (): McpServerAdd =>
    preset
      ? mcpServerFromPreset(preset, secret, credentials)
      : {
          name: custom.name.trim(),
          transport: "http",
          url: custom.url.trim(),
          ...(manualToken && custom.token.trim()
            ? { headers: { Authorization: `Bearer ${custom.token.trim()}` } }
            : {}),
        };
  const step = async (kind: "validate" | "register") => {
    if (!api || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (kind === "validate") {
        const request = body();
        const result = await api.post<McpServerPreview>(TOOLKIT.validate, request);
        if (!result.valid || !result.tools?.length) {
          setError(
            new Error(gt`No tools available. Check your account permissions and try again.`),
          );
        } else if (
          setup === "nx" &&
          request.transport === "stdio" &&
          request.cwd &&
          !result.tools.some((tool) => tool.name === "nx_workspace_path")
        ) {
          setError(new Error(gt`Choose the Nx project folder containing nx.json.`));
        } else {
          setReview({ request, preview: result });
        }
      } else if (review?.preview.valid) {
        await trackDesktopSubmission(api, "mcp_server_add", () =>
          api.post(TOOLKIT.servers, review.request),
        );
        props.onAdded();
      }
    } catch (cause) {
      setError(cause);
    }
    setBusy(false);
  };
  const ready = preset
    ? (!preset.secret || secret.trim().length > 0) &&
      !fields?.some(({ name }) => !credentials[name]?.trim())
    : custom.name.trim() && custom.url.trim();
  const connectionFields = (
    <>
      {preset?.connect.transport === "stdio" ? (
        <code className="rounded-lg bg-foreground/5 p-3 text-sm wrap-anywhere">
          {[preset.connect.command, ...preset.connect.args].join(" ")}
        </code>
      ) : null}
      {preset?.connect.transport === "http" && (phone || preset.id.startsWith("market-")) ? (
        <code className="text-sm wrap-anywhere">{preset.connect.url}</code>
      ) : null}
      {setup && (
        <p className="text-pac-sm text-muted-foreground">
          {setup === "nx"
            ? gt`Enter the full path to a trusted Nx project on this computer. Leave blank for documentation only.`
            : gt`Use an AWS profile configured on this computer. Leave both fields blank to use the defaults.`}
        </p>
      )}
      {localFields.map(({ name, label, placeholder }) => (
        <label key={name} className="flex flex-col gap-2 text-sm">
          {label}
          <Input
            autoComplete="off"
            placeholder={placeholder}
            disabled={busy}
            value={credentials[name] ?? ""}
            onChange={(event) => {
              setCredentials({ ...credentials, [name]: event.target.value });
              setReview(null);
              setError(null);
            }}
          />
        </label>
      ))}
      {fields && preset && (
        <>
          <a
            className="text-sm text-pac-chart-blue underline-offset-2 hover:underline"
            href={preset.docsUrl}
            target="_blank"
            rel="noreferrer"
          >
            {preset.description} <ExternalLinkIcon className="inline size-3" />
          </a>
          {fields.map(({ name, field }) => (
            <label key={name} className="flex flex-col gap-2 text-sm">
              {labels[field]}
              <Input
                type={field === "email" ? "email" : "password"}
                autoComplete="off"
                disabled={busy}
                value={credentials[name] ?? ""}
                onChange={(event) => {
                  setCredentials({ ...credentials, [name]: event.target.value });
                  setReview(null);
                }}
              />
            </label>
          ))}
        </>
      )}
      {preset?.secret ? (
        <>
          <LocalServerSetup preset={preset} />
          <label className="flex flex-col gap-2 text-sm leading-5.5 text-foreground">
            <span className="flex items-center justify-between gap-2">
              {preset.secret.label}
              {preset.secret.helpUrl ? (
                <a
                  href={preset.secret.helpUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-foreground underline-offset-2 hover:underline"
                >
                  <T>Get one</T>
                  <ExternalLinkIcon className="size-3" />
                </a>
              ) : null}
            </span>
            <Input
              type="password"
              autoComplete="off"
              disabled={busy}
              value={secret}
              placeholder={preset.secret.placeholder}
              onChange={(event) => {
                setSecret(event.target.value);
                setReview(null);
              }}
            />
          </label>
        </>
      ) : preset ? null : (
        <>
          {(
            [
              ["name", gt`Name`, "my-service"],
              ["url", gt`Server address`, "https://example.com/mcp"],
            ] as const
          ).map(([key, label, placeholder]) => (
            <label key={key} className="flex flex-col gap-2 text-sm leading-5.5 text-foreground">
              {label}
              <Input
                type="text"
                inputMode={key === "url" ? "url" : "text"}
                autoCapitalize="none"
                autoCorrect="off"
                disabled={busy}
                value={custom[key]}
                placeholder={placeholder}
                onChange={(event) => {
                  setCustom({
                    ...custom,
                    [key]: event.target.value,
                    token: key === "url" ? "" : custom.token,
                  });
                  setReview(null);
                  setError(null);
                }}
              />
            </label>
          ))}
          <details
            onToggle={(event) => {
              setManualToken(event.currentTarget.open);
              if (!event.currentTarget.open) setCustom((entry) => ({ ...entry, token: "" }));
              setReview(null);
            }}
          >
            <summary
              aria-disabled={busy}
              onClick={(event) => {
                if (busy) event.preventDefault();
              }}
              className="min-h-8 cursor-pointer content-center rounded-lg text-sm font-medium focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {phone ? (
                <>
                  <KeyRoundIcon size={20} />
                  {gt`MCP access token`}
                  <span>{gt`Optional`}</span>
                  <ChevronRightIcon size={16} />
                </>
              ) : (
                <T>Token (optional)</T>
              )}
            </summary>
            {manualToken ? (
              <div data-connector-token={phone ? "" : undefined}>
                <Input
                  type="password"
                  aria-label={gt`Token`}
                  autoComplete="off"
                  disabled={busy}
                  value={custom.token}
                  onChange={(event) => {
                    setCustom({ ...custom, token: event.target.value });
                    setReview(null);
                    setError(null);
                  }}
                />
                {phone && (
                  <>
                    <LockKeyholeIcon size={18} />
                    <p data-connector-caption="">{gt`Its token stays on this computer and never reaches a session or the call log.`}</p>
                  </>
                )}
              </div>
            ) : null}
          </details>
        </>
      )}
    </>
  );
  const tryConnection = () =>
    signInFirst
      ? props.onSignIn?.({ name: custom.name.trim(), url: custom.url.trim() })
      : void step("validate");
  if (phone) {
    const service = preset ?? (knownPublic ? localize(knownPublic) : undefined);
    const marketReview =
      title && props.initialServer && review?.request.transport === "http"
        ? {
            url: review.request.url,
            title,
            id: service?.id ?? serverIconId(review.request.name),
            preview: review.preview,
          }
        : null;
    const testing = preset?.connect.transport === "stdio";
    const explanation = testing
      ? gt`Testing downloads and runs this command on ${{ name: computer?.label ?? "" }}. Review the source first.`
      : manualToken || preset?.secret
        ? gt`Connect using an access token. PAC only saves the connection after you test and confirm it.`
        : knownPublic || (preset && !preset.id.startsWith("market-"))
          ? gt`This service is public. No sign-in is needed. PAC will test it once and list the available tools.`
          : gt`Pac tries it once and lists its tools. Nothing is saved until you confirm.`;
    return (
      <PhoneConnectorDialog
        market={!!marketReview}
        title={title ? gt`Connect ${{ name: title }}` : gt`Add custom MCP`}
        busy={busy}
        close={props.onClose}
        footer={
          <>
            {!marketReview && (
              <button type="button" disabled={busy} onClick={props.onClose}>{gt`Cancel`}</button>
            )}
            <button
              type="button"
              data-strong=""
              disabled={busy || !api || !ready}
              onClick={() => (preview?.valid ? void step("register") : tryConnection())}
            >
              {busy && <Spinner size="sm" />}
              {preview?.valid
                ? gt`Connect`
                : testing
                  ? gt`Run and preview tools`
                  : signInFirst
                    ? gt`Sign in`
                    : gt`Test connection`}
            </button>
          </>
        }
      >
        {marketReview ? (
          <PhoneConnectorIdentity
            title={marketReview.title}
            id={marketReview.id}
            description={gt`MCP · Nothing is saved until you confirm`}
          />
        ) : (
          service && (
            <PhoneConnectorIdentity
              id={service.id}
              title={service.title}
              description={
                service.id === "deepwiki"
                  ? gt`Public GitHub repository documentation`
                  : service.description
              }
            />
          )
        )}
        {marketReview ? (
          <PhoneMarketToolReview preview={marketReview.preview} endpoint={marketReview.url} />
        ) : review ? (
          <PhoneConnectorReview
            preview={review.preview}
            endpoint={
              review.request.transport === "http"
                ? review.request.url
                : [review.request.command, ...(review.request.args ?? [])].join(" ")
            }
          />
        ) : (
          <>
            <p data-connector-caption="">{explanation}</p>
            <div data-connector-fields="">{connectionFields}</div>
          </>
        )}
        <InlineError error={error} />
      </PhoneConnectorDialog>
    );
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && props.onClose()}>
      <DialogPopup data-pac-task-dialog="" className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {title ? gt`Connect ${{ name: title }}` : gt`Add an MCP server`}
          </DialogTitle>
          <DialogDescription>
            {preset?.connect.transport === "stdio" ? (
              gt`Testing downloads and runs this command on ${{ name: computer?.label ?? "" }}. Review the source first.`
            ) : preset && !preset.secret && !preset.id.startsWith("market-") ? (
              <T>This service is public: no sign-in. Pac tries it once and lists its tools.</T>
            ) : (
              <T>Pac tries it once and lists its tools. Nothing is saved until you confirm.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            {connectionFields}
            {preview ? <ToolPreviewList preview={preview} /> : null}
            <InlineError error={error} />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          {preview?.valid ? (
            <Button disabled={busy || api === null} onClick={() => void step("register")}>
              {busy ? <Spinner size="sm" /> : null}
              <T>Connect</T>
            </Button>
          ) : (
            <Button disabled={busy || !ready || api === null} onClick={tryConnection}>
              {busy ? <Spinner size="sm" /> : null}
              {signInFirst ? (
                <T>Sign in</T>
              ) : preset?.connect.transport === "stdio" ? (
                gt`Run and preview tools`
              ) : (
                <T>Try it</T>
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

type ClientRegistration = { clientId: string; clientSecret: string };

function RegistrationFields(props: {
  readonly serviceUrl: string;
  readonly loopback: boolean;
  readonly registration: ClientRegistration;
  readonly busy: boolean;
  readonly onChange: (value: ClientRegistration) => void;
}) {
  const gt = useGT();
  const phone = usePacCompact();
  const config = usePacResource<McpOAuthConfig>(TOOLKIT.oauthConfig);
  const callback =
    (!props.loopback && config.data?.callbackUrl) || config.data?.loopbackCallbackUrl;
  return (
    <div data-connector-registration="" className="flex flex-col gap-3 text-sm">
      <p>{gt`Register an OAuth app for ${{ host: new URL(props.serviceUrl).hostname }} with this redirect URL.`}</p>
      {callback && (
        <div className="flex items-center gap-2 rounded-lg bg-muted p-2">
          <code className="min-w-0 flex-1 select-text text-xs wrap-anywhere">{callback}</code>
          <CopyPillButton compact text={callback} />
        </div>
      )}
      <InlineError error={config.error} />
      <label className="flex flex-col gap-1">
        {gt`Client ID`}
        <Input
          placeholder={phone ? gt`Client ID` : undefined}
          autoComplete="off"
          disabled={props.busy}
          value={props.registration.clientId}
          onChange={(e) => props.onChange({ ...props.registration, clientId: e.target.value })}
        />
      </label>
      <label className="flex flex-col gap-1">
        {gt`Client secret (optional)`}
        <Input
          type="password"
          placeholder={phone ? gt`Client secret` : undefined}
          autoComplete="off"
          disabled={props.busy}
          value={props.registration.clientSecret}
          onChange={(e) => props.onChange({ ...props.registration, clientSecret: e.target.value })}
        />
      </label>
    </div>
  );
}

/**
 * 连接 by signing in: the cloud computer prepares the sign-in (discovery, client registration,
 * PKCE), the service's page opens in your browser, and this dialog follows along until it is
 * back. Then you see the tools and connect, as with a token.
 */
export function OAuthDialog(props: {
  readonly title: string;
  readonly server?: McpServerInfo | undefined;
  readonly preset?: McpServerPreset;
  readonly custom?: { readonly name: string; readonly url: string };
  readonly onPublic?: () => void;
  /** Sign in again for this connected server. */
  readonly reauthorize?: string;
  readonly onClose: () => void;
  readonly onAdded: () => void;
}) {
  const gt = useGT();
  const api = usePacApi();
  const phone = usePacCompact();
  const spec = props.preset?.connect.transport === "oauth" ? props.preset.connect : null;
  const locale = useLocale();
  const [region, setRegion] = useState("");
  const regions = spec?.regions;
  const regionNames = regions && new Intl.DisplayNames(locale, { type: "region" });
  const [publicServer, setPublicServer] = useState<RemoteServer>();
  const [client, setClient] = useState<ClientRegistration>();
  const serviceUrl = regions
    ? regions.find((entry) => entry.code === region)?.url
    : (spec?.url ?? props.custom?.url);
  const [session, setSession] = useState<McpOAuthSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  /** The latest sign-in, for the cleanup when the dialog goes away. */
  const live = useRef<McpOAuthSession | null>(null);
  const track = (next: McpOAuthSession | null) => {
    live.current = next;
    setSession(next);
  };

  const waitingId = session?.status === "waiting" ? session.id : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the cloud computer while the sign-in happens in another app (the browser), which calls no handler here
  useEffect(() => {
    if (api === null || waitingId === null) return;
    const timer = setInterval(() => {
      void api.get<McpOAuthSession>(TOOLKIT.oauthSession(waitingId)).then(
        (next) => {
          if (
            live.current?.id !== waitingId ||
            live.current.status !== "waiting" ||
            next.id !== waitingId
          )
            return;
          if (next.status !== "waiting") {
            setError(null);
            live.current = next;
            setSession(next);
          }
        },
        (cause: unknown) => {
          if (live.current?.id === waitingId && live.current.status === "waiting") setError(cause);
        },
      );
    }, 1500);
    return () => clearInterval(timer);
  }, [api, waitingId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closing by Escape or the overlay calls no handler of ours; unmount must stop the 127.0.0.1 catcher and drop an unfinished sign-in
  useEffect(
    () => () => {
      void pacBridge()
        ?.cancelOAuthRedirect()
        .catch(() => undefined);
      const left = live.current;
      live.current = null;
      if (api && left && left.status !== "registered")
        void api.delete(TOOLKIT.oauthSession(left.id)).catch(() => undefined);
    },
    [api],
  );

  const openSignIn = (next: McpOAuthSession) => {
    if (next.callback === "loopback") {
      const bridge = pacBridge();
      if (bridge === null) {
        setError(
          new Error(
            gt`This service only returns to your own device, so connect it from the Pac App, not a web browser.`,
          ),
        );
        return;
      }
      const callback = bridge.opensOAuthOnDevice
        ? bridge.catchOAuthRedirect(next.redirectUri, next.authorizeUrl)
        : bridge.catchOAuthRedirect(next.redirectUri);
      void callback
        .then(async (callbackUrl) => {
          if (callbackUrl === null || api === null || live.current?.id !== next.id) return;
          const result = await api.post<McpOAuthSession>(TOOLKIT.oauthComplete, { callbackUrl });
          if (live.current?.id === next.id && live.current.status === "waiting") track(result);
        })
        .catch((cause: unknown) => {
          if (live.current?.id === next.id && live.current.status === "waiting") setError(cause);
        });
      if (bridge.opensOAuthOnDevice) return;
    }
    window.open(next.authorizeUrl, "_blank", "popup,width=560,height=760");
  };

  const begin = async () => {
    if (api === null || (!props.reauthorize && !serviceUrl)) return;
    setBusy(true);
    setError(null);
    try {
      const next = props.reauthorize
        ? await api.post<McpOAuthSession>(TOOLKIT.oauthReauthorize(props.reauthorize), {})
        : await api.post<McpOAuthSession>(TOOLKIT.oauthStart, {
            name: props.preset?.id ?? props.custom?.name ?? "",
            url: serviceUrl,
            ...(spec?.scopes ? { scopes: spec.scopes } : {}),
            ...(spec?.auth ? { auth: spec.auth } : {}),
            ...(client?.clientId.trim() ? { clientId: client.clientId.trim() } : {}),
            ...(client?.clientSecret.trim() ? { clientSecret: client.clientSecret.trim() } : {}),
          });
      track(next);
      openSignIn(next);
    } catch (cause) {
      if (!props.reauthorize && isPacApiError(cause) && cause.code === "oauth_not_needed") {
        if (props.onPublic) props.onPublic();
        else if (props.preset && spec && serviceUrl && spec.auth !== "google")
          setPublicServer({ name: props.preset.id, url: serviceUrl });
        else setError(cause);
      } else if (
        !props.reauthorize &&
        !client &&
        serviceUrl &&
        isPacApiError(cause) &&
        ["oauth_register_failed", "google_client_missing", "oauth_client_missing"].includes(
          cause.code ?? "",
        )
      ) {
        setClient({ clientId: "", clientSecret: "" });
      } else setError(cause);
    }
    setBusy(false);
  };

  const finish = async () => {
    if (api === null || session === null) return;
    setBusy(true);
    setError(null);
    try {
      await trackSubmission(api, "mcp_oauth_register", () =>
        api.post<McpServerDetail>(TOOLKIT.oauthRegister(session.id), {}),
      );
      track({ ...session, status: "registered" });
      props.onAdded();
    } catch (cause) {
      setError(cause);
    }
    setBusy(false);
  };

  const status = session?.status ?? "idle";
  if (publicServer)
    return (
      <AddServerDialog
        preset={null}
        publicServer={publicServer}
        onClose={props.onClose}
        onAdded={props.onAdded}
      />
    );
  const accountFields = (
    <>
      {regions && (status === "idle" || status === "failed") && (
        <div className="flex flex-col items-start gap-2">
          <PacSelect
            label={gt`Region`}
            value={region}
            disabled={busy}
            options={[
              { value: "", label: gt`Region` },
              ...regions.map(({ code }) => ({
                value: code,
                label: regionNames?.of(code) ?? code,
              })),
            ]}
            onChange={(code) => {
              setRegion(code);
              setError(null);
              setClient(undefined);
              track(null);
            }}
          />
          {serviceUrl && (
            <span className="text-pac-sm text-muted-foreground wrap-anywhere">{serviceUrl}</span>
          )}
        </div>
      )}
      {client && serviceUrl && (status === "idle" || status === "failed") && (
        <RegistrationFields
          serviceUrl={serviceUrl}
          loopback={spec?.auth === "loopback"}
          registration={client}
          busy={busy}
          onChange={setClient}
        />
      )}
    </>
  );
  const heading = props.reauthorize
    ? gt`Sign in to ${{ name: props.title }} again`
    : gt`Connect ${{ name: props.title }}`;
  const cannotSignIn =
    busy ||
    api === null ||
    (!!regions && !serviceUrl) ||
    (client !== undefined && !client.clientId.trim());
  const signIn = () => {
    track(null);
    void begin();
  };
  if (phone) {
    const ready = status === "authorized";
    const registration = !!client && (status === "idle" || status === "failed");
    const preview = session?.preview;
    const canFinish = ready && preview?.valid && preview.tools.length > 0;
    const endpoint = session?.url ?? serviceUrl ?? props.server?.endpoint;
    const known =
      props.preset ??
      MCP_SERVER_PRESETS.find(({ connect }) =>
        props.server
          ? matchesServer(props.server, connect)
          : connect.transport !== "stdio" && connect.url === endpoint,
      );
    return (
      <PhoneConnectorDialog
        market={registration}
        title={heading}
        busy={busy}
        close={props.onClose}
        footer={
          <>
            {!registration && (
              <button type="button" disabled={busy} onClick={props.onClose}>{gt`Cancel`}</button>
            )}
            {status !== "waiting" && (
              <button
                type="button"
                data-strong=""
                disabled={ready ? busy || !api || !canFinish : cannotSignIn}
                onClick={ready ? () => void finish() : signIn}
              >
                {busy && <Spinner size="sm" />}
                {ready
                  ? props.reauthorize
                    ? gt`Done`
                    : gt`Connect`
                  : status === "failed"
                    ? gt`Try again`
                    : gt`Sign in`}
              </button>
            )}
          </>
        }
      >
        <PhoneConnectorIdentity
          title={props.title}
          id={serverIconId(props.title, known?.id)}
          description={
            registration
              ? undefined
              : endpoint
                ? gt`MCP · ${{ type: URL.parse(endpoint)?.host ?? endpoint }}`
                : "MCP"
          }
        />
        {status === "waiting" && session ? (
          <>
            <div data-connector-card="waiting">
              <span>
                <Spinner />
              </span>
              <strong>{gt`Waiting for you to sign in to ${{ name: props.title }}`}</strong>
              <p>{gt`Continue on the sign-in page, then return here to review tool access.`}</p>
            </div>
            <button type="button" data-connector-reopen="" onClick={() => openSignIn(session)}>
              <ExternalLinkIcon size={16} />
              {gt`Open the sign-in page again`}
            </button>
          </>
        ) : ready ? (
          canFinish && preview ? (
            <PhoneConnectorReview signedIn preview={preview} />
          ) : (
            <p
              data-connector-caption=""
              role="alert"
            >{gt`No tools available. Check your account permissions and try again.`}</p>
          )
        ) : (
          <>
            {!registration && (
              <p data-connector-caption="">{gt`Sign in on the service’s website. You’ll review its tools here before connecting.`}</p>
            )}
            <div data-connector-fields="">{accountFields}</div>
          </>
        )}
        {status === "failed" && session?.error && <InlineError error={new Error(session.error)} />}
        <InlineError error={error} />
      </PhoneConnectorDialog>
    );
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && props.onClose()}>
      <DialogPopup data-pac-task-dialog="" className="max-w-md">
        <DialogHeader>
          <DialogTitle>{heading}</DialogTitle>
          <DialogDescription>
            {status === "authorized" ? (
              <T>Signed in. Check what Pac can use; nothing is saved until you connect.</T>
            ) : (
              <T>
                Pac opens the service's sign-in page in your browser. Sign in there and allow
                access; this window continues by itself. The token stays on this computer.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            {accountFields}
            {status === "waiting" && session ? (
              <div className="flex flex-col gap-2 rounded-lg border border-foreground/10 p-3">
                <span className="flex items-center gap-2 text-sm text-foreground">
                  <Spinner size="sm" />
                  {gt`Waiting for you to sign in at ${{ host: session.authHost }}…`}
                </span>
                <a
                  href={session.authorizeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex min-h-8 items-center gap-1 self-start text-sm text-muted-foreground underline-offset-2 hover:underline"
                >
                  <T>Open the sign-in page again</T>
                  <ExternalLinkIcon className="size-3" />
                </a>
              </div>
            ) : null}
            {status === "authorized" && session?.preview ? (
              <ToolPreviewList preview={session.preview} />
            ) : null}
            {status === "failed" && session?.error ? (
              <InlineError error={new Error(session.error)} />
            ) : null}
            <InlineError error={error} />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={props.onClose}>
            <T>Cancel</T>
          </Button>
          {status === "authorized" ? (
            <Button disabled={busy} onClick={() => void finish()}>
              {busy ? <Spinner size="sm" /> : null}
              {props.reauthorize ? <T>Done</T> : <T>Connect</T>}
            </Button>
          ) : status === "waiting" ? (
            <Button disabled>
              <T>Waiting…</T>
            </Button>
          ) : (
            <Button disabled={cannotSignIn} onClick={signIn}>
              {busy ? <Spinner size="sm" /> : null}
              {status === "failed" ? <T>Try again</T> : <T>Sign in</T>}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
