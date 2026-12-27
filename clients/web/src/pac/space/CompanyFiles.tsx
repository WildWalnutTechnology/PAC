import { Tabs } from "@base-ui/react/tabs";
import { FILES, type FileListResponse } from "@t3tools/pac-contracts";
import { useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EllipsisIcon,
  FolderIcon,
  FolderOpenIcon,
  GitBranchIcon,
  LayoutGridIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useProjectEntriesQuery } from "~/components/files/projectFilesQueryState";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { cn } from "~/lib/utils";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { appName } from "../appNames";
import { usePacCachedRead } from "../cache/pacCache";
import { DesktopGlyph } from "../desktop/glyphs";
import { FileFormatIcon } from "../files/FileFormatIcon";
import { PhoneDictation } from "../touch/PhoneDictation";
import { folderListingQuery, parentPath } from "../files/files.logic";
import { linkHome } from "../workspace/computerLink.logic";
import { companyApps, type CompanyApp } from "./companyContent.logic";
import { companyFiles } from "./companyFiles.logic";
import { ProjectPullRequests } from "./ProjectPullRequests";
import { formatSpaceTime } from "./formatSpaceTime";
import type { SpaceOverview, SpaceOverviewInput } from "./spaceOverview.types";
import { useCompanyContent, type useOpenCompanyContent } from "./useCompanyContent";

type Filter = "all" | CompanyApp | "files";

export function useCompanyFileView() {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState<string | null>(null);
  // Leave Git unmounted until the first visit, then retain both lists and their scroll offsets.
  const [section, setSection] = useState<"content" | "git">();
  return { filter, setFilter, query, setQuery, section, setSection };
}

interface Props {
  readonly phone?: boolean;
  readonly view: ReturnType<typeof useCompanyFileView>;
  readonly latestFile: string | undefined;
  readonly project: SpaceOverviewInput;
  readonly overview: SpaceOverview;
  readonly canWrite: boolean;
  readonly open: ReturnType<typeof useOpenCompanyContent>;
  readonly onClose: () => void;
  readonly onBrowse: (path?: string) => void;
  readonly onCreate: (() => void) | undefined;
}

export function CompanyFiles({
  project,
  phone,
  overview,
  canWrite,
  open,
  onClose,
  onBrowse,
  onCreate,
  view,
  latestFile,
}: Props) {
  const gt = useGT();
  const resolve = useMessages();
  const labels = {
    all: gt`All`,
    "pac.docs": gt({ context: "PAC app name" })`Docs`,
    "pac.paper": gt({ context: "PAC app name" })`Design`,
    "pac.sheets": gt({ context: "PAC app name" })`Sheet`,
    files: gt`Files`,
  };
  const { environmentId, workspace, api } = project;
  const access = useFilesystemReadAccess(environmentId);
  const homeRoot = linkHome(workspace) ? undefined : overview.homeRoot;
  const { filter, setFilter, query, setQuery } = view;
  const allowGit = canWrite && Boolean(workspace);
  const gitVisible = allowGit && view.section === "git";
  const [limit, setLimit] = useState(100);
  const list = useRef<HTMLDivElement>(null);
  const change = overview.events.find(
    (event) => event.output || event.id.startsWith("checkpoint:"),
  );
  const revision =
    latestFile || change ? JSON.stringify([latestFile, change?.id, change?.date]) : undefined;
  const index = useProjectEntriesQuery(environmentId, workspace, undefined, revision);
  const folder = usePacCachedRead<FileListResponse>({
    scope: environmentId,
    api,
    path: access.canReadFiles && homeRoot ? FILES.list : null,
    query: folderListingQuery(homeRoot ?? ""),
    persist: false,
    reportRefreshErrors: true,
  });
  const native = useCompanyContent(project, overview, canWrite);
  const reload = () => {
    native.refresh();
    if (access.canReadFiles) {
      index.refresh();
      if (homeRoot) folder.reload();
    }
  };
  const loading = (access.canReadFiles && (index.isPending || folder.loading)) || native.loading;
  const refreshContent = () => {
    reload();
    overview.refresh?.();
  };
  const refresh = useEffectEvent(() => {
    if (!gitVisible && !document.hidden && !loading) reload();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh externally updated content only in a foreground window.
  useEffect(() => {
    const update = () => refresh();
    window.addEventListener("focus", update);
    const timer = window.setInterval(update, 60000);
    return () => {
      window.removeEventListener("focus", update);
      window.clearInterval(timer);
    };
  }, []);
  const { files, duplicates } = companyFiles(
    workspace,
    index.data?.entries ?? [],
    overview.nodes,
    homeRoot,
    folder.data?.entries ?? [],
  );
  const term = query?.trim().toLowerCase();
  const matches = files.filter((file) => !term || file.path.toLowerCase().includes(term));
  const sessions = new Map(
    overview.nodes.flatMap((node) =>
      node.kind === "session" && node.threadId ? [[node.threadId, node.label] as const] : [],
    ),
  );
  const items = native.items.filter((item) => {
    const owner = item.threadId && sessions.get(item.threadId);
    return (
      !term || [item.title, owner, item.target].some((value) => value?.toLowerCase().includes(term))
    );
  });
  function resetList() {
    setLimit(100);
    list.current?.scrollTo(0, 0);
  }
  function choose(choice: Filter) {
    resetList();
    setFilter(choice);
  }
  const all = filter === "all";
  const sections = companyApps.filter((id) =>
    all ? items.some((item) => item.appId === id) : filter === id,
  );
  const rowClass =
    "group flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus";
  function time(date: string | undefined) {
    return (
      date && (
        <time dateTime={date} className="shrink-0 text-xs text-pac-muted tabular-nums">
          {formatSpaceTime(date, resolve)}
        </time>
      )
    );
  }
  const tabClass =
    "flex h-8 min-w-0 items-center justify-center gap-1.5 rounded-md px-2 text-pac-sm font-medium text-pac-muted hover:text-pac-fg focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus data-active:bg-pac-base data-active:text-pac-fg data-active:shadow-sm pointer-coarse:h-11";
  return (
    <Tabs.Root
      value={gitVisible ? "git" : "content"}
      onValueChange={(value) => {
        if (value === "git" || value === "content") view.setSection(value);
      }}
      data-company-sidebar=""
      className="flex h-full min-h-0 min-w-0 flex-col bg-pac-base text-sm text-pac-fg"
    >
      <header className="pac-sidebar-titlebar flex h-(--workspace-topbar-height) shrink-0 items-center gap-1 px-3">
        {phone && (
          <button type="button" data-pac-phone-circle="" aria-label={gt`Back`} onClick={onClose}>
            <ChevronLeftIcon size={22} />
          </button>
        )}
        {allowGit ? (
          <Tabs.List
            aria-label={gt`Project content`}
            className="mr-auto flex min-w-0 items-center gap-0.5 rounded-lg bg-muted p-0.5"
          >
            <Tabs.Tab value="content" className={tabClass}>
              <span className="truncate">{gt`Project content`}</span>
            </Tabs.Tab>
            <Tabs.Tab value="git" className={cn(tabClass, "shrink-0")}>
              <GitBranchIcon size={14} aria-hidden />
              {gt`Git`}
            </Tabs.Tab>
          </Tabs.List>
        ) : phone ? (
          <div className="min-w-0 flex-1 text-center">
            <h2 data-work-body="" className="truncate font-semibold">{gt`Project content`}</h2>
            <span className="block truncate text-pac-sm text-(--pac-touch-quiet)">
              {project.name}
              {!canWrite && " · " + gt`Read only`}
            </span>
          </div>
        ) : (
          <h2 className="min-w-0 flex-1 truncate pl-1 font-semibold">{gt`Project content`}</h2>
        )}
        {phone && allowGit && (
          <Menu>
            <MenuTrigger
              render={<button type="button" data-pac-phone-circle="" aria-label={gt`More`} />}
            >
              <EllipsisIcon size={23} />
            </MenuTrigger>
            <MenuPopup side="bottom" align="end">
              {!gitVisible && (
                <MenuItem disabled={loading} onClick={refreshContent}>
                  {gt`Refresh`}
                  <RefreshCwIcon className="ms-auto" />
                </MenuItem>
              )}
              {access.canReadFiles && onCreate && (
                <MenuItem onClick={onCreate}>
                  {gt`Create file`}
                  <PlusIcon className="ms-auto" />
                </MenuItem>
              )}
              {access.canReadFiles && (
                <MenuItem onClick={() => onBrowse()}>
                  {gt`Open project folder`}
                  <FolderOpenIcon className="ms-auto" />
                </MenuItem>
              )}
              {companyApps.map((appId) => {
                const name = appName(appId);
                return (
                  <MenuItem key={appId} onClick={() => void open({ appId })}>
                    {gt`Open ${{ name }} in workspace`}
                    <ArrowUpRightIcon className="ms-auto" />
                  </MenuItem>
                );
              })}
            </MenuPopup>
          </Menu>
        )}
        {phone && !allowGit && <span className="size-11 shrink-0" aria-hidden />}
        {!phone && !gitVisible && (
          <>
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={gt`Search project contents`}
              title={gt`Search project contents`}
              aria-pressed={query !== null}
              onClick={() => {
                resetList();
                setQuery(query === null ? "" : null);
              }}
            >
              <SearchIcon />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={gt`Refresh`}
              title={gt`Refresh`}
              onClick={refreshContent}
              disabled={loading}
            >
              <RefreshCwIcon className={cn(loading && "motion-safe:animate-spin")} />
            </Button>
          </>
        )}
        {!phone && (
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt`Close`}
            title={gt`Close`}
            onClick={onClose}
          >
            <XIcon />
          </Button>
        )}
      </header>
      <Tabs.Panel
        value="content"
        keepMounted
        data-company-files=""
        className="flex min-h-0 flex-1 flex-col data-hidden:hidden"
      >
        {(phone || query !== null) && (
          <div className="relative mb-2 px-3">
            {phone && (
              <SearchIcon
                aria-hidden
                size={21}
                className="pointer-events-none absolute top-1/2 left-9 z-10 -translate-y-1/2 text-(--pac-touch-quiet)"
              />
            )}
            <Input
              type="search"
              autoFocus={!phone}
              value={query ?? ""}
              aria-label={gt`Search project contents`}
              placeholder={phone ? gt`Search project contents` : gt`Search project contents…`}
              onChange={(event) => {
                resetList();
                setQuery(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setQuery(null);
                  resetList();
                }
              }}
            />
            {phone && !gitVisible && !query && (
              <div className="absolute top-1/2 right-6 z-10 -translate-y-1/2 text-(--pac-touch-quiet)">
                <PhoneDictation
                  onText={(value) => {
                    resetList();
                    setQuery(value);
                  }}
                />
              </div>
            )}
          </div>
        )}
        <div
          role="group"
          aria-label={gt`Categories`}
          className="mx-2 mb-2 grid shrink-0 grid-cols-5 gap-0.5 border-b border-border pb-2"
        >
          {(["all", ...companyApps, "files"] as const).map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              className="flex h-15 min-w-0 flex-col items-center justify-center gap-1 rounded-lg text-xs font-medium text-pac-muted hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus aria-pressed:bg-pac-focus/10 aria-pressed:text-pac-focus"
              onClick={() => choose(id)}
            >
              <span
                aria-hidden
                className={cn("grid place-items-center", phone ? "size-7" : "size-6")}
              >
                {id === "all" ? (
                  <LayoutGridIcon size={phone ? 23 : 20} />
                ) : id === "files" ? (
                  <FolderIcon size={phone ? 23 : 21} />
                ) : (
                  <DesktopGlyph kind="app" appId={id} size={phone ? 28 : 23} />
                )}
              </span>
              <span className="max-w-full truncate">{labels[id]}</span>
            </button>
          ))}
        </div>
        <div
          ref={list}
          className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-2 pb-4"
        >
          {sections.map((appId) => {
            const rows = items.filter((item) => item.appId === appId);
            const count = all ? 3 : limit;
            const name = appName(appId);
            return (
              <section key={appId} aria-label={name} data-phone-native={phone ? "" : undefined}>
                {(!phone || (all && rows.length > count)) && (
                  <div className="flex min-h-9 items-center gap-1 pl-2">
                    <h3 className="mr-auto truncate text-xs font-semibold text-pac-muted">
                      {name} · {rows.length}
                    </h3>
                    {all && rows.length > count && (
                      <Button variant="ghost-muted" size="sm" onClick={() => choose(appId)}>
                        {gt`View all`}
                        <ChevronRightIcon />
                      </Button>
                    )}
                    {!phone && canWrite && rows.length > 0 && (
                      <Button
                        variant="ghost-muted"
                        size="icon-sm"
                        title={gt`Open in workspace`}
                        aria-label={gt`Open ${{ name }} in workspace`}
                        onClick={() => void open({ appId })}
                      >
                        <ArrowUpRightIcon />
                      </Button>
                    )}
                  </div>
                )}
                {rows.slice(0, count).map((item) => {
                  const owner = item.threadId ? sessions.get(item.threadId) : undefined;
                  // Older receipts have only an object ID. Lead with the source
                  // conversation until the live editor reports its own title.
                  const title = item.title ?? owner ?? name;
                  const detail = item.title ? owner : (owner ? name + " · " : "") + item.target;
                  return (
                    <Tooltip key={item.target}>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            className={rowClass}
                            disabled={!canWrite}
                            aria-label={item.title ?? title + " · " + item.target}
                            onClick={() => void open(item)}
                          />
                        }
                      >
                        <DesktopGlyph kind="app" appId={appId} size={phone ? 53 : 25} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{title}</span>
                          {phone ? (
                            <span className="mt-1 block truncate text-xs text-pac-muted">
                              {name}
                              {item.date ? (
                                <>
                                  {" · "}
                                  {time(item.date)}
                                </>
                              ) : detail && detail !== title ? (
                                " · " + detail
                              ) : (
                                ""
                              )}
                            </span>
                          ) : (
                            detail &&
                            detail !== title && (
                              <span className="block truncate text-xs text-pac-muted">
                                {detail}
                              </span>
                            )
                          )}
                        </span>
                        {phone
                          ? canWrite && (
                              <ArrowUpRightIcon size={20} className="text-(--pac-touch-blue)" />
                            )
                          : time(item.date)}
                      </TooltipTrigger>
                      <TooltipPopup side="left">{title}</TooltipPopup>
                    </Tooltip>
                  );
                })}
                {!all && rows.length > limit && (
                  <Button
                    variant="ghost-muted"
                    size="sm"
                    onClick={() => setLimit(limit + 100)}
                  >{gt`Show more`}</Button>
                )}
                {!rows.length && (
                  <div className="flex flex-col items-center gap-3 px-3 py-9 text-center text-sm text-pac-muted">
                    <DesktopGlyph kind="app" appId={appId} size={42} />
                    <p role="status">
                      {native.loading
                        ? gt`Loading…`
                        : term
                          ? gt`No results found`
                          : gt`No ${{ name }} items in this project yet.`}
                    </p>
                    {canWrite && (
                      <Button variant="outline" size="sm" onClick={() => void open({ appId })}>
                        {gt`Open ${{ name }} in workspace`}
                        <ArrowUpRightIcon />
                      </Button>
                    )}
                  </div>
                )}
              </section>
            );
          })}
          {(all || filter === "files") && (
            <section aria-label={gt`Files`}>
              <div className="flex min-h-9 items-center gap-0.5 pl-2">
                <h3 className="mr-auto truncate text-xs font-semibold text-pac-muted">
                  {gt`Files`}
                  {!phone && access.canReadFiles && " · " + matches.length}
                </h3>
                {phone && !allowGit && (
                  <button
                    type="button"
                    aria-label={gt`Refresh`}
                    className="grid size-11 place-items-center text-(--pac-touch-quiet)"
                    disabled={loading}
                    onClick={refreshContent}
                  >
                    <RefreshCwIcon
                      size={18}
                      className={cn(loading && "motion-safe:animate-spin")}
                    />
                  </button>
                )}
                {(!phone || !allowGit) && access.canReadFiles && onCreate && (
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={gt`Create file`}
                    title={gt`Create file`}
                    onClick={onCreate}
                  >
                    <PlusIcon />
                  </Button>
                )}
                {(!phone || !allowGit) && access.canReadFiles && (
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={gt`Open project folder`}
                    title={gt`Open project folder`}
                    onClick={() => onBrowse()}
                  >
                    <FolderOpenIcon />
                  </Button>
                )}
              </div>
              {!access.canReadFiles ? (
                <p role="status" className="p-3 text-xs text-pac-muted">
                  {access.isPending
                    ? gt`Loading…`
                    : (access.error ?? gt`This connection cannot read host files.`)}
                </p>
              ) : (
                <>
                  {(index.error || folder.error) && (
                    <div role="alert" className="p-2 text-xs text-pac-muted">
                      {index.error ?? folder.error?.message}{" "}
                      <Button size="sm" variant="ghost-muted" onClick={reload}>{gt`Retry`}</Button>
                    </div>
                  )}
                  {index.data?.truncated && (
                    <button
                      type="button"
                      className="p-2 text-left text-xs text-pac-action"
                      onClick={() => onBrowse()}
                    >{gt`Some files are not listed. Browse the project folder.`}</button>
                  )}
                  {!matches.length && !index.error && !folder.error && (
                    <p role="status" className="px-2 py-8 text-center text-xs text-pac-muted">
                      {loading ? gt`Loading…` : term ? gt`No matching files` : gt`No files yet`}
                    </p>
                  )}
                  {matches.slice(0, limit).map((file) => (
                    <Tooltip key={file.path}>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            aria-label={file.name}
                            className={rowClass}
                            onClick={() =>
                              canWrite ? void open({ path: file.path }) : onBrowse(file.path)
                            }
                          />
                        }
                      >
                        <FileFormatIcon
                          entry={{ name: file.name, type: "file" }}
                          size={phone ? 47 : 25}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{file.name}</span>
                          {(phone || duplicates.has(file.name)) && (
                            <span className="block truncate text-xs text-pac-muted">
                              {phone
                                ? [project.name, parentPath(file.path)].filter(Boolean).join("/")
                                : parentPath(file.path) || project.name}
                            </span>
                          )}
                        </span>
                        {time(file.date)}
                      </TooltipTrigger>
                      <TooltipPopup side="left" className="break-all">
                        {file.path}
                      </TooltipPopup>
                    </Tooltip>
                  ))}
                  {matches.length > limit && (
                    <Button
                      size="sm"
                      variant="ghost-muted"
                      onClick={() => setLimit(limit + 100)}
                    >{gt`Show more`}</Button>
                  )}
                </>
              )}
            </section>
          )}
        </div>
      </Tabs.Panel>
      {allowGit && (
        <Tabs.Panel
          value="git"
          keepMounted={view.section !== undefined}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain data-hidden:hidden"
        >
          <ProjectPullRequests
            key={project.projectId}
            phoneProject={
              phone
                ? { name: project.name, computerName: project.computerName, active: gitVisible }
                : undefined
            }
            environmentId={environmentId}
            projectId={project.projectId}
            workspace={workspace}
          />
        </Tabs.Panel>
      )}
    </Tabs.Root>
  );
}
