import { useGT } from "gt-react";
import { ChevronRightIcon, CircleXIcon, FileIcon, SearchIcon } from "lucide-react";
import { useRef, useState } from "react";

import { useProjectPathSearch } from "~/state/queries";
import type { Project } from "~/types";
import { WorkSessions, type WorkPanel } from "./PhoneWorkActivity";
import type { PhoneProject } from "./PhoneProjectCard";
import { PhoneDictation } from "./PhoneDictation";

export function PhoneSearchField({
  value,
  setValue,
  label,
  close,
}: {
  value: string;
  setValue: (value: string) => void;
  label: string;
  close: () => void;
}) {
  const gt = useGT();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div data-work-search-field="" className="mx-[18px] flex h-[60px] shrink-0 items-center gap-3">
      <div
        data-work-search-fill=""
        className="flex h-12 min-w-0 flex-1 items-center gap-2 rounded-full ps-4 pe-1 text-muted-foreground"
      >
        <SearchIcon className="shrink-0" size={21} />
        <input
          type="search"
          ref={input}
          autoFocus
          value={value}
          aria-label={label}
          placeholder={label}
          onChange={(event) => setValue(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (!event.nativeEvent.isComposing && event.key === "Escape") close();
          }}
          data-work-body=""
          className="h-full min-w-0 flex-1 appearance-none bg-transparent text-(--pac-touch-ink) outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
        />
        {!value ? (
          <PhoneDictation onText={setValue} />
        ) : (
          <button
            type="button"
            className="grid size-11 shrink-0 place-items-center rounded-full"
            aria-label={gt`Clear search`}
            onClick={() => {
              setValue("");
              input.current?.focus();
            }}
          >
            <CircleXIcon size={19} />
          </button>
        )}
      </div>
      <button
        type="button"
        data-work-body=""
        className="min-h-11 min-w-11 shrink-0 font-medium text-(--pac-touch-blue)"
        onClick={close}
      >
        {gt`Cancel`}
      </button>
    </div>
  );
}

function ProjectMatches({
  project,
  query,
  open,
}: {
  project: Project;
  query: string;
  open: (project: Project, path: string) => void;
}) {
  const gt = useGT();
  const [limit, setLimit] = useState(5);
  const result = useProjectPathSearch(
    {
      environmentId: project.environmentId,
      cwd: project.workspaceRoot,
      kind: "file",
      query,
    },
    limit,
  );
  if (result.isPending || result.searchedQuery !== query)
    return (
      <p role="status" className="py-3 text-sm text-muted-foreground">
        {project.title} · {gt`Searching…`}
      </p>
    );
  if (result.error)
    return (
      <button
        type="button"
        className="min-h-11 w-full text-start text-sm text-muted-foreground"
        onClick={result.refresh}
      >
        {project.title} · {result.error} · {gt`Retry`}
      </button>
    );
  return (
    <>
      {result.entries.map(({ path }) => {
        const parts = path.split("/");
        const name = parts.pop();
        return (
          <button
            type="button"
            className="flex min-h-[68px] w-full items-center gap-4 border-b border-border text-start"
            key={path}
            onClick={() => open(project, path)}
          >
            <FileIcon size={21} className="shrink-0 text-(--pac-touch-blue)" />
            <span className="min-w-0 flex-1">
              <span data-work-body="" className="block truncate">
                {name}
              </span>
              <span className="mt-0.5 block truncate text-sm text-muted-foreground">
                {[project.title, ...parts].join(" / ")}
              </span>
            </span>
            <ChevronRightIcon size={14} className="shrink-0 text-muted-foreground" />
          </button>
        );
      })}
      {result.truncated && limit < 200 && (
        <button
          type="button"
          className="min-h-11 text-(--pac-touch-blue)"
          onClick={() => setLimit(Math.min(200, limit + 20))}
        >
          {gt`Show more`} · {project.title}
        </button>
      )}
    </>
  );
}

export function PhoneWorkSearch({
  panel,
  nodes,
  close,
  openFiles,
  onOpen,
}: {
  panel: WorkPanel;
  nodes: readonly PhoneProject[];
  close: () => void;
  openFiles: (project: Project, path: string) => void;
  onOpen: (node: PhoneProject) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "projects" | "threads" | "files">("all");
  const [limit, setLimit] = useState(3);
  const needle = query.trim().toLocaleLowerCase();
  const projects = nodes.filter(({ project }) =>
    project.title.toLocaleLowerCase().includes(needle),
  );
  const labels = { all: gt`All`, projects: gt`Projects`, threads: gt`Threads`, files: gt`Files` };
  return (
    <>
      <PhoneSearchField
        value={query}
        setValue={(value) => {
          setQuery(value);
          setLimit(3);
        }}
        close={close}
        label={gt`Search projects`}
      />
      <div
        data-work-safe=""
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-(--work-inset)"
      >
        <div data-work-search-filters="" className="mt-5 flex gap-2 overflow-x-auto scrollbar-none">
          {(["all", "projects", "threads", "files"] as const).map((key) => (
            <button
              key={key}
              type="button"
              data-work-secondary=""
              className="min-h-11 min-w-[62px] shrink-0 rounded-full bg-(--pac-touch-sheet) px-3 font-medium aria-pressed:bg-(--pac-touch-ink) aria-pressed:text-(--pac-touch-canvas)"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {labels[key]}
            </button>
          ))}
        </div>
        <div data-work-search-results="" className="contents">
          {(filter === "projects" || (filter === "all" && projects.length > 0)) && (
            <section className="mt-8">
              <h2 className="text-sm text-muted-foreground">{labels.projects}</h2>
              {projects.map((node) => (
                <button
                  key={node.key}
                  type="button"
                  onClick={() => onOpen(node)}
                  className="flex min-h-[68px] w-full items-center gap-3 border-b border-border text-start"
                >
                  <span className="min-w-0 flex-1">
                    <span data-work-body="" className="block truncate font-medium">
                      {node.project.title}
                    </span>
                    <span className="block truncate text-sm text-muted-foreground">
                      {node.project.workspaceRoot}
                    </span>
                  </span>
                  <ChevronRightIcon size={14} />
                </button>
              ))}
              {!projects.length && (
                <p className="py-4 text-sm text-muted-foreground">{gt`No projects found`}</p>
              )}
            </section>
          )}
          {(filter === "threads" || (filter === "all" && needle)) && (
            <WorkSessions panel={panel} nodes={nodes} query={needle} />
          )}
          {needle && (filter === "all" || filter === "files") && (
            <section className="mt-8">
              <h2 className="text-sm text-muted-foreground">{labels.files}</h2>
              <div>
                {nodes.slice(0, limit).map(({ key, project }) => (
                  <ProjectMatches
                    key={key}
                    project={project}
                    query={query.trim().slice(0, 256)}
                    open={openFiles}
                  />
                ))}
                <p className="hidden py-4 text-sm text-muted-foreground only:block">{gt`No files found`}</p>
              </div>
              {nodes.length > limit && (
                <button
                  type="button"
                  className="min-h-11 text-(--pac-touch-blue)"
                  onClick={() => setLimit(limit + 3)}
                >
                  {gt`Search more projects`}
                </button>
              )}
            </section>
          )}
        </div>
      </div>
    </>
  );
}
