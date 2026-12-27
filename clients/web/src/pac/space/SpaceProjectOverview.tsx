import { useGT, useMessages } from "gt-react";
import {
  FolderOpenIcon,
  HistoryIcon,
  LayoutGridIcon,
  SearchIcon,
  PanelRightIcon,
  FilesIcon,
} from "lucide-react";
import { lazy, Suspense, useLayoutEffect, useState } from "react";

import { THREAD_MAIN_CONTENT_MIN_WIDTH } from "~/components/threadSidebarWidth";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import type { ResourceAction } from "./SpaceResourceDialog";
import { useBotAppNewBot } from "../bots/botAppNewBot";
import { spaceFileId } from "./spaceOverview.logic";
import { formatSpaceTime } from "./formatSpaceTime";
import { createPortal } from "react-dom";
import { useRouter } from "@tanstack/react-router";
import { openWorkspaceBot, openWorkspaceSession } from "../workspace/openWorkspaceConversation";
import { CompanyFiles, useCompanyFileView } from "./CompanyFiles";
import { useOpenCompanyContent } from "./useCompanyContent";
import { observeResize } from "~/lib/observeResize";
import { Sheet, SheetPopup, SheetTitle } from "~/components/ui/sheet";
import { PacRightPanel, usePacRightPanelHost } from "../PacPageFrame";
import { usePaperTouch, usePacCompact } from "../shell/pacPhone";
import { usePhonePageBack } from "../shell/PhoneNavigation";
import type { ProjectView } from "../touch/PhoneProjectExplorer";
import { TouchProjectOverview } from "../touch/TouchProjectOverview";
import { SpaceLoadingLogo } from "./SpaceLoadingLogo";
import { useSupervisor } from "../bots/supervisor/useSupervisor";
import { PacComputerScope } from "../usePacApi";
import { SupervisorButton, SupervisorHeader } from "./SupervisorButton";
import { SpaceBoardChat, useBoardChat } from "./SpaceBoardChat";
import type { BoardFocus } from "./spaceBoard.logic";
import { useSpaceTreeActions } from "./useSpaceTreeActions";
import { useWorkPresentation } from "./useWorkPresentation";
import { useWorkEntrance } from "./useWorkEntrance";
import { SpaceWorkTree } from "./SpaceWorkTree";
import { SpaceResultDetail } from "./SpaceResultDetail";
import { useSpaceNodeKinds } from "./spaceNodeKinds";
import { useSpaceOverview } from "./useSpaceOverview";
import type {
  SpaceEvent,
  SpaceNode,
  SpaceNodeKind,
  SpaceOverview,
  SpaceOverviewInput,
} from "./spaceOverview.types";

const SUPERVISOR_MIN_WIDTH = 360;
const SupervisorConversationView = lazy(() =>
  import("../bots/supervisor/SupervisorBot").then((m) => ({
    default: m.SupervisorConversationView,
  })),
);
const WorkspaceLeadDialog = lazy(() =>
  import("../bots/WorkspaceBotDialog").then((m) => ({ default: m.WorkspaceLeadDialog })),
);
const ResourceDialog = lazy(() => import("./SpaceResourceDialog"));
const ProjectFolder = lazy(() => import("./SpaceProjectFolder"));
const LinkedPreview = lazy(() =>
  import("../files/PacLinkedFilePreview").then((module) => ({
    default: module.PacLinkedFilePreview,
  })),
);

interface OverviewProps extends SpaceOverviewInput {
  readonly loading: boolean;
  readonly error: string | undefined;
  readonly onRefresh: () => void;
  readonly onOpenFiles: (homeRoot?: string) => void;
  readonly onOpenMembers: () => void;
  readonly canWrite: boolean;
  readonly phoneBranch?: string | undefined;
  readonly boardHeader: HTMLElement | null;
  readonly searchOpen: boolean;
  readonly onSearchOpenChange: (value: boolean) => void;
}

export default function SpaceProjectOverview(props: OverviewProps) {
  const gt = useGT();
  const router = useRouter();
  const host = usePacRightPanelHost();
  const touch = usePaperTouch();
  const narrow = usePacCompact();
  const [rowWidth, setRowWidth] = useState(0);

  const [tree, setTree] = useState(false);
  const [phoneView, setPhoneView] = useState<ProjectView | null>("tree");
  const [projectSearch, setProjectSearch] = useState(false);
  const fileView = useCompanyFileView();
  const [choosingLead, setChoosingLead] = useState(false);
  const [supervisorOpen, setSupervisorOpen] = useState<boolean>();
  const [filesOpen, setFilesOpen] = useState(true);
  const [filesSheetOpen, setFilesSheetOpen] = useState(false);
  const [side, setSide] = useState<"files" | "supervisor">();
  const [action, setAction] = useState<ResourceAction | null>(null);
  const [addedFiles, setAddedFiles] = useState<string[]>([]);
  const [focus, setFocus] = useState<BoardFocus | null>(null);
  const overview = useSpaceOverview(props, addedFiles, focus?.id);
  const [stop, setStop] = useState<number | null>(null);
  const openContent = useOpenCompanyContent(props, overview);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [searchKind, setSearchKind] = useState<"all" | "session" | "bot">("all");
  const chat = useBoardChat(props, overview, focus, setFocus);
  const supervisorBot = overview.canDispatch && !chat.lead?.paused ? chat.lead : undefined;
  const supervisor = useSupervisor(props.api, props.projectId, supervisorBot?.botId);
  const showSupervisor = !!supervisorBot && side !== "files";
  const splitWidth = THREAD_MAIN_CONTENT_MIN_WIDTH + SUPERVISOR_MIN_WIDTH;
  const compactFiles = narrow || (rowWidth > 0 && rowWidth < 790);
  const compact = showSupervisor ? narrow || (rowWidth > 0 && rowWidth < splitWidth) : compactFiles;
  const showFiles = compactFiles ? setFilesSheetOpen : setFilesOpen;
  const panelOpen = showSupervisor
    ? (supervisorOpen ?? !compact)
    : compactFiles
      ? filesSheetOpen
      : filesOpen;
  // Measure the full split row, including the panel, to avoid oscillating at the breakpoint.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe the available row, including changes to the left navigation.
  useLayoutEffect(() => {
    const row = host?.parentElement;
    if (!row) return;
    const measure = () => setRowWidth(row.clientWidth);
    measure();
    return observeResize(row, measure);
  }, [host]);
  const panelLabel = showSupervisor ? gt`Supervisor bot` : gt`Project content`;
  function toggleFiles() {
    setSide("files");
    showFiles(!panelOpen || showSupervisor);
  }
  function closeSidebar() {
    if (!showSupervisor) return showFiles(false);
    setSupervisorOpen(false);
    requestAnimationFrame(() => {
      props.boardHeader
        ?.querySelector<HTMLButtonElement>('[data-space-supervisor-button="collapsed"]')
        ?.focus({ preventScroll: true });
    });
  }
  const [file, setFile] = useState<(SpaceNode & { versionId?: string | undefined }) | null>(null);

  const selected = overview.nodes.find((node) => node.id === detailId);
  const loading = props.loading || Boolean(overview.loading);
  const { environmentId } = props;

  const initialRead = props.loading && !props.activity;
  const phoneTree = narrow && phoneView === "tree" && !tree;
  const presentation = useWorkPresentation({
    api: props.api,
    projectId: props.projectId,
    canWrite: props.canWrite,
    overview,
    records: chat.records,
    stop,
    enabled: (!touch || tree || phoneTree) && !props.error,
    loading: initialRead || Boolean(overview.timelineLoading),
  });
  const { root, waiting, preload } = useWorkEntrance(
    !projectSearch &&
      !props.error &&
      ((initialRead && (touch || !presentation.clock.selected)) ||
        (!phoneTree && presentation.pending)),
  );

  usePhonePageBack(
    !narrow
      ? null
      : projectSearch
        ? () => setProjectSearch(false)
        : focus
          ? () => setFocus(null)
          : tree
            ? () => setTree(false)
            : phoneView === "tree"
              ? null
              : backToProject,
  );

  function backToProject() {
    setPhoneView(phoneView === "sessions" ? null : "tree");
  }

  function openChat(requestedBotId?: string) {
    const botId = requestedBotId ?? chat.lead?.botId;
    if (supervisorBot && botId === supervisorBot.botId) {
      setProjectSearch(false);
      setSide("supervisor");
      setSupervisorOpen(true);
      return;
    }
    if (
      botId &&
      overview.canDispatch &&
      chat.members.some((bot) => bot.botId === botId && !bot.paused)
    ) {
      void openWorkspaceBot(router, environmentId, props.projectId, botId);
      return;
    }
    setProjectSearch(true);
  }
  function browse() {
    props.onOpenFiles(overview.homeRoot);
  }
  function openFile(node: SpaceNode, versionId?: string) {
    if (
      !versionId &&
      stop === null &&
      props.canWrite &&
      node.path &&
      node.cwd === props.workspace
    ) {
      void openContent({ path: node.path });
      return;
    }
    setFile({ ...node, versionId });
  }
  function open(node: SpaceNode) {
    setDetailId(null);
    if (
      node.kind === "bot" &&
      node.botId &&
      overview.canDispatch &&
      chat.members.some((bot) => bot.botId === node.botId && !bot.paused)
    ) {
      openChat(node.botId);
    } else if (node.kind === "session" && node.threadId) {
      if (!node.sessionRootId || !props.canWrite) setAction({ kind: "messages", node });
      else void openWorkspaceSession(router, environmentId, node.threadId);
    } else if (node.kind === "file" && (node.path || node.homePath)) {
      openFile(node);
    } else if (node.kind === "member") {
      props.onOpenMembers();
    } else if (node.kind === "project") {
      browse();
    } else {
      setDetailId(node.id);
    }
  }
  function openNode(id: string) {
    const node = overview.nodes.find((item) => item.id === id);
    if (node) open(node);
  }
  const newBot = useBotAppNewBot();
  // New bot is the BOTS page's own: the Bot app makes it, opens its chat, and it joins this Space.
  const resource = (next: ResourceAction) => {
    if (
      next.kind === "bot" &&
      props.canWrite &&
      newBot?.({
        environmentId,
        projectId: props.projectId,
        title: props.name,
        workspaceRoot: props.workspace,
      })
    )
      return;
    setAction(next);
  };
  const edits = useSpaceTreeActions(props, overview, resource, open);
  function save(id: string) {
    setAction(null);
    if (action?.kind === "session" && id.startsWith("session:")) {
      void openWorkspaceSession(router, environmentId, id.slice("session:".length));
    }
    overview.refresh?.();
    props.onRefresh();
  }
  const refresh = () => {
    props.onRefresh();
    overview.refresh?.();
  };
  const files = (
    <CompanyFiles
      view={fileView}
      open={openContent}
      latestFile={addedFiles[0]}
      project={props}
      overview={overview}
      onBrowse={(path) =>
        path
          ? setFile({ kind: "file", id: "folder", label: props.name, cwd: props.workspace, path })
          : browse()
      }
      canWrite={props.canWrite}
      phone={narrow}
      onClose={narrow ? backToProject : () => showFiles(false)}
      onCreate={props.canWrite ? () => setAction({ kind: "file" }) : undefined}
    />
  );
  const sidebar =
    showSupervisor && supervisorBot
      ? {
          bot: supervisorBot,
          plan: supervisor.plan,
          onClose: closeSidebar,
          onExpand: () =>
            void openWorkspaceBot(
              router,
              environmentId,
              props.projectId,
              supervisorBot.botId,
              true,
            ),
        }
      : undefined;
  const panel = sidebar ? (
    <PacComputerScope value={environmentId}>
      <Suspense fallback={<SupervisorHeader sidebar={sidebar} />}>
        <SupervisorConversationView
          key={JSON.stringify([environmentId, props.projectId, sidebar.bot.botId])}
          api={props.api}
          projectId={props.projectId}
          botId={sidebar.bot.botId}
          state={supervisor}
          sidebar={sidebar}
        />
      </Suspense>
    </PacComputerScope>
  ) : (
    files
  );
  const result = focus && !focus.referenceOnly && chat.active && (
    <SpaceResultDetail
      key={chat.active.id}
      event={chat.active}
      records={chat.records}
      focus={focus}
      onFocus={setFocus}
      onQuote={(quote) => {
        const node = overview.nodes.find(
          (n) => n.kind === "session" && quote.nodeIds.includes(n.id),
        );
        if (node?.threadId) setAction({ kind: "messages", node, quote });
      }}
      overview={overview}
      loading={loading}
      onSelect={(id) => {
        setFocus(null);
        openNode(id);
      }}
      onPreview={(node, versionId) => setFile({ ...node, versionId })}
      environmentId={environmentId}
    />
  );
  return (
    <>
      <NodeSearch
        key={searchKind}
        initialKind={searchKind}
        open={props.searchOpen}
        setOpen={(value) => {
          if (!value) setSearchKind("all");
          props.onSearchOpenChange(value);
        }}
        overview={overview}
        records={chat.records}
        onResult={(id) => {
          setProjectSearch(false);
          setFocus({ id });
        }}
        onSelect={(id) => {
          setFocus(null);
          setProjectSearch(false);
          openNode(id);
        }}
      />
      {choosingLead && props.canWrite && (
        <Suspense fallback={null}>
          <WorkspaceLeadDialog
            target={{
              environmentId,
              projectId: props.projectId,
              title: props.name,
              workspaceRoot: props.workspace,
            }}
            onClose={() => setChoosingLead(false)}
            onCreated={() => {
              setChoosingLead(false);
              setSide("supervisor");
              setSupervisorOpen(true);
            }}
          />
        </Suspense>
      )}
      {selected && (
        <Dialog
          open
          onOpenChange={(value) => {
            if (!value) setDetailId(null);
          }}
        >
          <DialogPopup data-pac-task-dialog="">
            <DialogHeader>
              <DialogTitle>{selected.label}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <NodeDetail
                key={selected.id}
                node={selected}
                overview={overview}
                onEdit={props.canWrite ? setAction : undefined}
                onSelect={openNode}
              />
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      )}
      {result && !projectSearch && (
        <Dialog
          open
          onOpenChange={(value) => {
            if (!value) setFocus(null);
          }}
        >
          <DialogPopup data-pac-task-dialog="" className="w-full max-w-4xl" showCloseButton={false}>
            <DialogTitle className="sr-only">{chat.active?.title}</DialogTitle>
            <DialogPanel className="@container/space">{result}</DialogPanel>
          </DialogPopup>
        </Dialog>
      )}
      {props.boardHeader &&
        createPortal(
          <>
            {!touch && !projectSearch && (
              <Button
                size="icon-sm"
                variant="ghost-muted"
                title={gt`Project files`}
                aria-label={gt`Project files`}
                onClick={browse}
              >
                <FolderOpenIcon />
              </Button>
            )}
            {touch && !projectSearch && (
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-pressed={tree}
                aria-label={gt`Work tree`}
                onClick={() => setTree(!tree)}
              >
                <LayoutGridIcon />
              </Button>
            )}
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-expanded={panelOpen && !showSupervisor}
              aria-label={gt`Project content`}
              title={gt`Project content`}
              onClick={toggleFiles}
            >
              {supervisorBot ? <FilesIcon /> : <PanelRightIcon />}
            </Button>
            {supervisorBot && !(panelOpen && showSupervisor) && (
              <SupervisorButton
                bot={supervisorBot}
                plan={supervisor.plan}
                onOpen={() => openChat()}
              />
            )}
          </>,
          props.boardHeader,
        )}
      {panelOpen &&
        host &&
        (compact ? (
          <Sheet
            open
            onOpenChange={(open) => {
              if (!open) closeSidebar();
            }}
          >
            <SheetPopup
              className={showSupervisor ? "w-full max-w-md" : "max-w-sm"}
              showCloseButton={false}
            >
              <SheetTitle className="sr-only">{panelLabel}</SheetTitle>
              {panel}
            </SheetPopup>
          </Sheet>
        ) : (
          createPortal(
            <PacRightPanel
              key={showSupervisor ? "supervisor" : "files"}
              ariaLabel={panelLabel}
              rowWidth={rowWidth}
              defaultWidth={showSupervisor ? 400 : 348}
              minWidth={showSupervisor ? SUPERVISOR_MIN_WIDTH : 300}
              resizeKey={showSupervisor ? "pac:space:supervisor-width" : "pac:company:files-width"}
            >
              {panel}
            </PacRightPanel>,
            host,
          )
        ))}
      {action && (props.canWrite || action.kind === "messages") && (
        <Suspense fallback={null}>
          <ResourceDialog
            action={action}
            project={props}
            homeRoot={overview.homeRoot}
            onClose={() => setAction(null)}
            onSaved={save}
            onFile={(path) => {
              setAddedFiles((previous) => [path, ...previous.filter((item) => item !== path)]);
              save(spaceFileId(props.workspace, path));
            }}
          />
        </Suspense>
      )}
      <div className="relative flex h-full min-h-0 min-w-0 flex-col">
        {preload && <SpaceLoadingLogo ref={preload} fading={!waiting} />}
        <div ref={root} className={cn("flex min-h-0 flex-1 flex-col", projectSearch && "hidden")}>
          {waiting ? null : touch && !tree ? (
            <TouchProjectOverview
              explorer={
                narrow
                  ? {
                      view: phoneView,
                      presentation,
                      setStop,
                      back: backToProject,
                      select: setPhoneView,
                      files,
                      projectName: props.name,
                      computer: props.computerName,
                      branch: props.phoneBranch,
                      search: () => props.onSearchOpenChange(true),
                      graph: () => setTree(true),
                    }
                  : undefined
              }
              overview={overview}
              lead={chat.lead}
              loading={loading}
              records={chat.records}
              warning={[props.error, overview.warning].filter(Boolean).join(" · ")}
              showChat={() => openChat()}
              onAdd={props.canWrite ? () => setAction({ kind: "session" }) : undefined}
              onBrowse={browse}
              onOpen={open}
              members={props.detail?.members.length ?? (props.canWrite ? 1 : 0)}
              onResources={(kind) => {
                setSearchKind(kind);
                props.onSearchOpenChange(true);
              }}
              onResult={(id) => setFocus({ id })}
              onMembers={props.onOpenMembers}
              onRefresh={refresh}
            />
          ) : (
            <SpaceWorkTree
              presentation={presentation}
              edits={edits}
              projectId={props.projectId}
              canWrite={props.canWrite}
              setStop={setStop}
              records={chat.records}
              overview={overview}
              lead={chat.lead}
              supervisorId={chat.supervisorId}
              supervisorCall={
                supervisorBot && supervisor.data?.leadId === supervisorBot.botId
                  ? supervisor.data.calls?.[0]
                  : undefined
              }
              supervisorPlan={supervisor.plan}
              loading={loading}
              warning={[props.error, overview.warning].filter(Boolean).join(" · ")}
              onResult={(event) => {
                const record = chat.records.find(
                  (row) => row.id === event.id || row.nodeIds.includes(event.id),
                );
                if (record) setFocus({ id: record.id });
                else openNode(event.id);
              }}
              onFile={openFile}
              onOpen={open}
              onChat={() => {
                if (!chat.supervisorId && props.canWrite && props.workspace && stop === null)
                  setChoosingLead(true);
                else openChat();
              }}
            />
          )}
        </div>
        {projectSearch && result && (
          <div className="@container/space min-h-0 flex-1 overflow-y-auto p-4">{result}</div>
        )}
        {projectSearch && (
          <section
            className={cn(
              "flex min-h-0 min-w-0 flex-1 flex-col",
              !!result && "max-h-[42%] border-t border-border",
            )}
          >
            <SpaceBoardChat chat={chat} select={openChat} onClose={() => setProjectSearch(false)} />
          </section>
        )}
      </div>
      {file && (
        <Suspense fallback={null}>
          {file.homePath ? (
            <Dialog
              open
              onOpenChange={(value) => {
                if (!value) setFile(null);
              }}
            >
              <DialogPopup data-pac-task-dialog="" className="w-full max-w-4xl">
                <DialogHeader>
                  <DialogTitle>{file.label}</DialogTitle>
                </DialogHeader>
                <DialogPanel className="flex h-[65dvh] min-h-0 flex-col">
                  <LinkedPreview
                    environmentId={environmentId}
                    source={{ device: null, path: file.homePath }}
                    versionId={file.versionId}
                  />
                </DialogPanel>
              </DialogPopup>
            </Dialog>
          ) : (
            <ProjectFolder
              environmentId={environmentId}
              cwd={file.cwd ?? props.workspace}
              initialPath={file.path}
              onClose={() => setFile(null)}
            />
          )}
        </Suspense>
      )}
    </>
  );
}

function NodeSearch({
  initialKind,
  records,
  onResult,
  open,
  setOpen,
  overview,
  onSelect,
}: {
  initialKind: SpaceNodeKind | "all";
  records: readonly SpaceEvent[];
  onResult: (id: string) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
  overview: SpaceOverview;
  onSelect: (id: string) => void;
}) {
  const gt = useGT();
  const kinds = useSpaceNodeKinds();
  const resolve = useMessages();

  const [kind, setKind] = useState<SpaceNodeKind | "all">(initialKind);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(40);
  const needle = query.trim().toLowerCase();
  const counts = new Map<SpaceNodeKind, number>();
  const matches: SpaceNode[] = [];
  if (open) {
    for (const node of overview.nodes) {
      if (node.kind === "session" && !node.sessionRootId) continue;
      const branch = node.kind === "session" && node.sessionRootId !== node.id;
      if (!branch) counts.set(node.kind, (counts.get(node.kind) ?? 0) + 1);
      if (branch && !needle) continue;
      if (kind !== "all" && node.kind !== kind) continue;
      if (
        !needle ||
        [node.label, node.detail, node.path, node.homePath, node.model, node.hash].some((value) =>
          value?.toLowerCase().includes(needle),
        )
      )
        matches.push(node);
    }
  }
  const nodeIds = new Set(matches.map((node) => node.id));
  // Retained versions and notes may have no current node to open.
  const results =
    open && needle && kind === "all"
      ? records.filter(
          (event) =>
            (event.output || event.screenshot || !nodeIds.has(event.id)) &&
            [event.title, event.body].some((text) => text?.toLowerCase().includes(needle)),
        )
      : [];
  const total = matches.length + results.length;
  const filters = [
    {
      key: "all" as const,
      icon: LayoutGridIcon,
      label: gt`All`,
      count: Array.from(counts.values()).reduce((sum, n) => sum + n, 0),
    },
    ...(Object.keys(kinds) as SpaceNodeKind[])
      .map((key) => ({
        key,
        ...kinds[key],
        count: counts.get(key) ?? 0,
      }))
      .filter((item) => item.count || item.key === kind),
  ];
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogPopup
        data-pac-task-dialog=""
        variant="solid"
        className="overflow-hidden sm:max-w-[720px] [&>button]:end-4 [&>button]:top-4 [&>button]:z-20"
      >
        <div className="grid min-h-0 sm:grid-cols-[190px_minmax(0,1fr)] max-sm:grid-rows-[auto_minmax(0,1fr)]">
          <div className="flex min-h-0 min-w-0 flex-col gap-4 bg-muted/50 p-5 sm:border-e">
            <DialogTitle className="mx-1 max-sm:me-8">{gt({
              context: "Space project relationship map",
            })`Project overview`}</DialogTitle>
            <div
              role="group"
              aria-label={gt`Filter`}
              className="flex min-h-0 gap-1 overflow-auto overscroll-contain sm:flex-col"
            >
              {filters.map(({ key, label, icon: Icon, count }) => (
                <button
                  type="button"
                  key={key}
                  aria-pressed={key === kind}
                  className={cn(
                    "flex min-h-9 shrink-0 items-center gap-2 rounded-lg px-2.5 text-left text-pac-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                    key === kind
                      ? "bg-foreground/8 font-medium text-foreground"
                      : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
                  )}
                  onClick={() => {
                    setKind(key);
                    setLimit(40);
                  }}
                >
                  <Icon size={16} className="shrink-0" />
                  <span className="truncate">{label}</span>
                  <span className="ms-auto text-xs text-muted-foreground tabular-nums">
                    {count}
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="flex min-h-0 min-w-0 flex-col gap-3 p-5">
            <div className="relative shrink-0 sm:pe-9 [&_input]:h-9 [&_input]:ps-9">
              <Input
                type="search"
                autoFocus
                aria-label={gt`Search`}
                placeholder={gt`Search`}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setLimit(40);
                }}
              />
              <SearchIcon
                size={16}
                className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground"
              />
            </div>
            <div
              key={JSON.stringify([kind, needle])}
              className="h-[min(52dvh,420px)] min-h-0 overflow-y-auto overscroll-contain"
            >
              {matches.slice(0, limit).map((node) => {
                const { label, icon: Icon } = kinds[node.kind];
                const detail = [
                  kind === "all" ? label : null,
                  node.homePath ?? node.path ?? node.detail,
                  node.model,
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <Tooltip key={node.id}>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-muted focus-visible:bg-muted"
                          onClick={() => {
                            setOpen(false);
                            onSelect(node.id);
                          }}
                        />
                      }
                    >
                      <Icon size={16} className="shrink-0 text-pac-muted" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm">{node.label}</span>
                        {detail && (
                          <span className="block truncate text-xs text-pac-muted">{detail}</span>
                        )}
                      </span>
                    </TooltipTrigger>
                    <TooltipPopup>{[node.label, detail].filter(Boolean).join(" · ")}</TooltipPopup>
                  </Tooltip>
                );
              })}
              {results.slice(0, Math.max(0, limit - matches.length)).map((event) => (
                <button
                  key={event.id}
                  type="button"
                  data-space-search-result={event.id}
                  className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-muted focus-visible:bg-muted"
                  onClick={() => {
                    setOpen(false);
                    onResult(event.id);
                  }}
                >
                  <HistoryIcon size={16} className="shrink-0 text-pac-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{event.title}</span>
                    <span className="block truncate text-xs text-pac-muted">
                      {[event.output?.path, formatSpaceTime(event.date, resolve)]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                </button>
              ))}
              {total === 0 && <p className="p-4 text-sm text-pac-muted">{gt`No results found.`}</p>}
              {total > limit && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setLimit(limit + 40)}
                >{gt`Show more`}</Button>
              )}
            </div>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

function NodeDetail({
  node,
  overview,
  onEdit,
  onSelect,
}: {
  node: SpaceNode;
  overview: SpaceOverview;
  onEdit: ((action: ResourceAction) => void) | undefined;
  onSelect: (id: string) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const kinds = useSpaceNodeKinds();
  const [limit, setLimit] = useState(8);
  const byId = new Map(overview.nodes.map((item) => [item.id, item]));
  const edges = overview.edges.filter((edge) => {
    if (edge.from !== node.id && edge.to !== node.id) return false;
    const other = byId.get(edge.from === node.id ? edge.to : edge.from);
    return other && other.kind !== "project" && other.kind !== "computer";
  });
  const metadata = [
    node.model,
    formatSpaceTime(node.date, resolve),
    node.homePath ?? node.cwd ?? node.path,
  ].filter(Boolean);
  return (
    <section>
      <div className="flex flex-wrap items-center gap-2">
        {metadata.length > 0 && (
          <p className="min-w-0 flex-1 text-xs wrap-anywhere text-pac-muted">
            {metadata.join(" · ")}
          </p>
        )}
        {onEdit && node.kind === "bot" && (
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onEdit({ kind: "profile", node })}
            >{gt`Edit`}</Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onEdit({ kind: "instructions", node })}
            >{gt`Edit instructions`}</Button>
          </>
        )}
      </div>
      {node.detail && node.detail !== node.label && !metadata.includes(node.detail) && (
        <p className="mt-2 max-h-40 overflow-auto text-sm whitespace-pre-wrap wrap-anywhere">
          {node.detail}
        </p>
      )}
      {edges.length > 0 && (
        <details key={node.id} open className="mt-2">
          <summary className="cursor-pointer text-xs text-pac-muted hover:text-foreground">{gt`Details`}</summary>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {edges.slice(0, limit).map((edge) => {
              const other = byId.get(edge.from === node.id ? edge.to : edge.from);
              if (!other) return null;
              const RelatedIcon = kinds[other.kind].icon;
              return (
                <button
                  key={JSON.stringify([edge.from, edge.to, edge.label])}
                  type="button"
                  className={cn(
                    "flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs hover:bg-foreground/10",
                    "bg-muted",
                  )}
                  onClick={() => onSelect(other.id)}
                >
                  <RelatedIcon size={13} className="shrink-0" />
                  <span className="truncate text-pac-muted">{edge.label}</span>
                  <span className="max-w-48 truncate">{other.label}</span>
                </button>
              );
            })}
            {edges.length > limit && (
              <Button variant="ghost" size="sm" onClick={() => setLimit(limit + 16)}>
                {gt`Show more`} · {edges.length - limit}
              </Button>
            )}
          </div>
        </details>
      )}
    </section>
  );
}
