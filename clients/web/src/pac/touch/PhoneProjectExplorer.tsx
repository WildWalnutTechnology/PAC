import { useGT, useMessages } from "gt-react";
import {
  ChevronLeftIcon,
  EllipsisIcon,
  FolderOpenIcon,
  MessageCircleIcon,
  MessageSquareIcon,
  SearchIcon,
  SquarePenIcon,
  WorkflowIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { formatSpaceTime } from "../space/formatSpaceTime";
import { useSpaceDateLabel } from "../space/useSpaceDateLabel";
import type { SpaceNode } from "../space/spaceOverview.types";
import type { useWorkPresentation } from "../space/useWorkPresentation";
import { PhoneWorkTree } from "./PhoneWorkTree";
import { PhoneDictation } from "./PhoneDictation";
import type { TouchProjectProps } from "./TouchProjectOverview";
import { taskGroup } from "./taskGroups";

export type ProjectView = "tree" | "files" | "timeline" | "sessions";
export type ProjectExplorer = {
  view: ProjectView | null;
  presentation: ReturnType<typeof useWorkPresentation>;
  setStop: (at: number | null) => void;
  back: () => void;
  select: (view: ProjectView | null) => void;
  files: ReactNode;
  projectName: string;
  computer: string;
  branch: string | undefined;
  search: () => void;
  graph: () => void;
};

export function PhoneProjectExplorer(props: TouchProjectProps & { explorer: ProjectExplorer }) {
  const gt = useGT();
  const resolve = useMessages();
  const label = useSpaceDateLabel();
  const { overview, records, explorer } = props;
  const { view, select, projectName } = explorer;
  const [period, setPeriod] = useState<"all" | "chat" | "output" | "recording">("all");
  const [term, setTerm] = useState("");
  const sessions = view === "sessions";
  const tabs = [
    { id: "tree", label: gt`Work tree`, Icon: WorkflowIcon },
    { id: "files", label: gt`Project content`, Icon: FolderOpenIcon },
  ] as const;
  const nodes = sessions
    ? overview.nodes.filter(
        (node) =>
          node.kind === "session" &&
          node.sessionRootId === node.id &&
          !node.archivedSession &&
          node.label.toLowerCase().includes(term.trim().toLowerCase()),
      )
    : [];
  const sections = sessions
    ? [
        { group: "attention", title: gt`Needs your attention` },
        { group: "running", title: gt`In progress` },
        { group: "review", title: gt`Ready to review` },
        { group: null, title: gt`Recent` },
      ].map(({ group, title }) => ({
        title,
        rows: nodes.filter((node) => taskGroup(node.threadStatus ?? "idle") === group),
      }))
    : [];
  const history =
    view === "timeline"
      ? records.filter(
          (record) =>
            period === "all" ||
            (period === "output" && record.output) ||
            (period === "recording" && record.screenshot) ||
            (period === "chat" && !record.output && !record.screenshot),
        )
      : [];
  const renderNode = (node: SpaceNode) => {
    const ongoing = taskGroup(node.threadStatus ?? "idle");
    return (
      <button
        key={node.id}
        type="button"
        data-phone-work-node={ongoing ?? "idle"}
        className="flex min-h-20 w-full items-center gap-3 px-3 py-2 text-start"
        onClick={() => props.onOpen(node)}
      >
        <MessageSquareIcon size={22} className="shrink-0" />
        <span className="min-w-0 flex-1">
          <span data-work-session="" className="block truncate font-medium">
            {node.label}
          </span>
          <span className="mt-1 block truncate text-sm text-muted-foreground">
            {[
              node.model ?? gt`Session`,
              ongoing === "running"
                ? gt`Running`
                : ongoing === "attention"
                  ? gt`Needs your attention`
                  : ongoing === "review"
                    ? gt`Ready to review`
                    : node.detail,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
        <time data-work-time="" className="text-muted-foreground">
          {formatSpaceTime(node.date, resolve)}
        </time>
      </button>
    );
  };
  return (
    <div data-phone-explorer={view} className="relative flex min-h-0 flex-1 flex-col">
      {view === "files" ? (
        explorer.files
      ) : view === "tree" ? (
        <PhoneWorkTree {...props} />
      ) : (
        <>
          <header className="flex h-12.5 shrink-0 items-center gap-3 px-4.5">
            <button
              type="button"
              data-pac-phone-circle=""
              aria-label={sessions ? gt`Back to project overview` : gt`Back to work tree`}
              onClick={explorer.back}
            >
              <ChevronLeftIcon size={22} />
            </button>
            <div className="min-w-0 flex-1 text-center">
              <h2 data-work-body="" className="truncate font-semibold">
                {sessions ? gt`Project conversations` : gt`Work timeline`}
              </h2>
              <p data-work-time="" className="truncate text-muted-foreground">
                {projectName}
              </p>
            </div>
            {sessions && props.onAdd ? (
              <button
                type="button"
                data-pac-phone-circle=""
                aria-label={gt`New thread`}
                onClick={props.onAdd}
              >
                <SquarePenIcon size={21} />
              </button>
            ) : (
              <Menu>
                <MenuTrigger
                  render={<button type="button" data-pac-phone-circle="" aria-label={gt`More`} />}
                >
                  <EllipsisIcon size={22} />
                </MenuTrigger>
                <MenuPopup side="bottom" align="end">
                  <MenuItem onClick={props.onRefresh}>{gt`Refresh`}</MenuItem>
                  <MenuItem onClick={explorer.search}>{gt`Search`}</MenuItem>
                  <MenuItem onClick={explorer.graph}>{gt`Graph view`}</MenuItem>
                </MenuPopup>
              </Menu>
            )}
          </header>
          <div
            key={view}
            className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both overscroll-contain px-5 pb-(--work-overlay)"
          >
            {sessions ? (
              <>
                <div className="mt-6 flex h-12 items-center gap-3 rounded-full bg-(--pac-touch-sheet) ps-4 pe-1">
                  <SearchIcon size={21} className="shrink-0 text-muted-foreground" />
                  <input
                    type="search"
                    data-work-body=""
                    aria-label={gt`Search conversations`}
                    placeholder={gt`Search conversations`}
                    className="min-w-0 flex-1 bg-transparent outline-none"
                    value={term}
                    onChange={(event) => setTerm(event.target.value)}
                  />
                  {!term && <PhoneDictation onText={setTerm} />}
                </div>
                {sections.map(
                  ({ title, rows }) =>
                    rows.length > 0 && (
                      <section key={title}>
                        <h2 className="mt-8 text-sm text-muted-foreground">{title}</h2>
                        {rows.map(renderNode)}
                      </section>
                    ),
                )}
                {!nodes.length && (
                  <p
                    role="status"
                    className="mt-8 text-center text-muted-foreground"
                  >{gt`No matching conversations`}</p>
                )}
              </>
            ) : (
              <>
                <div className="mt-6 flex flex-wrap gap-2">
                  {(["all", "chat", "output", "recording"] as const).map((key) => (
                    <button
                      key={key}
                      type="button"
                      className="min-h-11 rounded-full bg-(--pac-touch-sheet) px-4 aria-pressed:bg-(--pac-touch-ink) aria-pressed:text-(--pac-touch-canvas)"
                      aria-pressed={period === key}
                      onClick={() => setPeriod(key)}
                    >
                      {key === "all"
                        ? gt`All`
                        : key === "chat"
                          ? gt`Threads`
                          : key === "output"
                            ? gt`Documents`
                            : gt`Recordings`}
                    </button>
                  ))}
                </div>
                {history.map((record, index) => (
                  <div key={record.id}>
                    {(index === 0 || label(history[index - 1]!.date) !== label(record.date)) && (
                      <h2 data-work-section="" className="my-6">
                        {label(record.date)}
                      </h2>
                    )}
                    <button
                      type="button"
                      className="relative ms-2 flex min-h-24 w-full items-start gap-3 border-s border-border ps-6 pe-2 pb-6 text-start"
                      onClick={() => props.onResult(record.id)}
                    >
                      <span className="absolute top-1 -start-2 size-4 rounded-full border-2 border-(--pac-touch-blue) bg-(--pac-touch-canvas)" />
                      <span className="min-w-0 flex-1">
                        <span data-work-session="" className="block truncate font-medium">
                          {record.title}
                        </span>
                        <span className="mt-2 block truncate text-sm text-muted-foreground">
                          {[record.actor, record.output?.path].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                      <time data-work-time="" className="text-muted-foreground">
                        {formatSpaceTime(record.date, resolve)}
                      </time>
                    </button>
                  </div>
                ))}
                {!history.length && (
                  <p
                    role="status"
                    className="mt-8 text-center text-muted-foreground"
                  >{gt`No dated work records yet.`}</p>
                )}
              </>
            )}
          </div>
        </>
      )}
      {sessions ? (
        props.onAdd && (
          <div data-phone-dock="">
            <button
              type="button"
              data-work-primary=""
              className="my-auto w-full"
              onClick={props.onAdd}
            >
              <SquarePenIcon size={18} />
              {gt`New thread`}
            </button>
          </div>
        )
      ) : (
        <div data-phone-dock="">
          <nav
            data-pac-phone-capsule=""
            aria-label={projectName}
            className="flex min-w-0 flex-1 p-1.25"
          >
            {tabs.map(({ id, label, Icon }) => (
              <button
                key={id}
                data-work-tab=""
                className="flex min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-full"
                type="button"
                aria-current={(view === "timeline" ? "tree" : view) === id ? "page" : undefined}
                onClick={() => select(id)}
              >
                <Icon size={22} />
                <span className="w-full truncate">{label}</span>
              </button>
            ))}
          </nav>
          <button
            type="button"
            aria-label={gt`Chat`}
            data-pac-phone-capsule=""
            className="grid aspect-square h-full place-items-center"
            onClick={props.showChat}
          >
            <MessageCircleIcon size={24} />
          </button>
        </div>
      )}
    </div>
  );
}
