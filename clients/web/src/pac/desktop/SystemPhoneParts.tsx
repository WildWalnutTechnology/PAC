import { useGT } from "gt-react";
import { ChevronLeftIcon, LockKeyholeIcon, RefreshCwIcon, SearchIcon, XIcon } from "lucide-react";
import { type ReactNode } from "react";

import { Checkbox } from "~/components/ui/checkbox";
import { formatBytes, formatFixed } from "~/lib/formatBytes";
import { PhoneDictation } from "../touch/PhoneDictation";
import { PAC_APP_IDS } from "./desktop.logic";
import { DesktopGlyph } from "./glyphs";
import type { CleanupTask, ProcessSort } from "./systemInfo.logic";
import "./systemPhone.css";

export function SystemPhoneHeader(props: {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly back: () => void;
  readonly refresh?: (() => void) | undefined;
  readonly refreshing?: boolean;
  readonly actions?: ReactNode;
}) {
  const gt = useGT();
  return (
    <header data-phone-system-header="">
      <button type="button" data-pac-phone-circle="" aria-label={gt`Back`} onClick={props.back}>
        <ChevronLeftIcon size={21} strokeWidth={2.4} />
      </button>
      <div>
        <h2>{props.title}</h2>
        {props.subtitle && <p>{props.subtitle}</p>}
      </div>
      <div>
        {props.refresh && (
          <button
            type="button"
            data-pac-phone-circle=""
            disabled={props.refreshing}
            aria-busy={props.refreshing}
            aria-label={gt`Refresh`}
            onClick={props.refresh}
          >
            <RefreshCwIcon
              size={20}
              strokeWidth={1.7}
              className={props.refreshing ? "motion-safe:animate-spin" : undefined}
            />
          </button>
        )}
        {props.actions}
      </div>
    </header>
  );
}

export function SystemPhoneSearch(props: {
  readonly value: string;
  readonly onChange: (text: string) => void;
  readonly placeholder: string;
}) {
  const gt = useGT();
  return (
    <div data-phone-system-search="">
      <SearchIcon size={21} strokeWidth={1.7} aria-hidden />
      <input
        type="search"
        aria-label={props.placeholder}
        placeholder={props.placeholder}
        value={props.value}
        onChange={(event) => props.onChange(event.currentTarget.value)}
      />
      {props.value && (
        <button
          type="button"
          className="grid size-11 shrink-0 place-items-center"
          aria-label={gt`Clear search`}
          onClick={() => props.onChange("")}
        >
          <XIcon size={19} aria-hidden />
        </button>
      )}
      {!props.value && <PhoneDictation onText={props.onChange} />}
    </div>
  );
}

export function SystemProcessFilter(props: {
  readonly sort: ProcessSort;
  readonly onSort: (next: ProcessSort) => void;
  readonly query: string;
  readonly onChange: (query: string) => void;
}) {
  const gt = useGT();
  return (
    <>
      <div data-phone-system-segments="" role="group" aria-label={gt`Sort by`}>
        {(["memory", "cpu"] as const).map((sort) => (
          <button
            key={sort}
            type="button"
            aria-pressed={sort === props.sort}
            onClick={() => props.onSort(sort)}
          >
            {sort === "memory" ? gt({ context: "RAM use" })`Memory` : "CPU"}
          </button>
        ))}
      </div>
      <SystemPhoneSearch
        placeholder={gt`Search processes or apps`}
        value={props.query}
        onChange={props.onChange}
      />
    </>
  );
}

export function matchesProcess(task: CleanupTask, query: string) {
  return [task.name, task.kind === "app" ? task.id : String(task.pid)].some((value) =>
    value.toLowerCase().includes(query.trim().toLowerCase()),
  );
}

export function SystemTaskList(props: {
  readonly tasks: readonly CleanupTask[];
  readonly sort: ProcessSort;
  readonly selection?: {
    readonly isSelected: (task: CleanupTask) => boolean;
    readonly toggle: (task: CleanupTask, checked: boolean) => void;
  };
}) {
  const gt = useGT();
  if (!props.tasks.length)
    return <p className="text-center text-muted-foreground">{gt`No results found`}</p>;
  const Row = props.selection ? "label" : "div";
  return (
    <ul data-phone-system-list="" data-phone-system-tasks="">
      {props.tasks.map((task) => {
        const locked = task.kind === "process" && !task.startId;
        const key = task.kind === "app" ? "app:" + task.id : "pid:" + task.pid + ":" + task.startId;
        return (
          <li key={key}>
            <Row data-phone-system-line="">
              {props.selection &&
                (locked ? (
                  <LockKeyholeIcon
                    aria-label={gt`Protected`}
                    className="size-5 shrink-0 text-muted-foreground"
                  />
                ) : (
                  <Checkbox
                    checked={props.selection.isSelected(task)}
                    aria-label={task.name}
                    onCheckedChange={(checked) => props.selection?.toggle(task, checked === true)}
                  />
                ))}
              {task.kind === "app" ? (
                <DesktopGlyph kind="app" appId={task.id} size={40} />
              ) : (
                <DesktopGlyph
                  kind={locked ? "system" : "terminal"}
                  appId={locked ? PAC_APP_IDS.system : PAC_APP_IDS.terminal}
                  size={40}
                />
              )}
              <span className="grid min-w-0 flex-1 gap-1">
                <span className="truncate">{task.name}</span>
                <small>
                  {task.kind === "app"
                    ? gt({ context: "memory user kind" })`App`
                    : "PID " + task.pid}
                </small>
              </span>
              <span data-phone-system-value="">
                {props.sort === "cpu"
                  ? task.cpu === null
                    ? "–"
                    : formatFixed(task.cpu, 1) + "%"
                  : formatBytes(task.bytes)}
              </span>
            </Row>
          </li>
        );
      })}
    </ul>
  );
}
