import { useState } from "react";
import { useGT } from "gt-react";
import { PacMorphIcon } from "../PacMorphIcon";
import { PacSelect, Segmented } from "../settings/ui";
import { usePacCompact } from "../shell/pacPhone";
import { FILE_FILTERS, type FileFilter } from "./files.logic";

export type ViewMode = "list" | "grid";
const VIEW_KEY = "pac:files-view:v1";

export function useFilesViewMode(initial: ViewMode) {
  const phone = usePacCompact();
  const key = phone ? "pac:phone-files-view:v1:" + initial : VIEW_KEY;
  const [view, setView] = useState<ViewMode>(() => {
    try {
      const stored = window.localStorage.getItem(key);
      return stored === "list" || stored === "grid" ? stored : initial;
    } catch {
      return initial;
    }
  });
  const change = (mode: ViewMode) => {
    setView(mode);
    try {
      window.localStorage.setItem(key, mode);
    } catch {
      // The choice still applies when storage is unavailable.
    }
  };
  return [view, change] as const;
}

export function useFileFilterOptions() {
  const gt = useGT();
  const phone = usePacCompact();
  const filterLabel = (option: FileFilter) =>
    option === "all"
      ? gt({ context: "file filter" })`All`
      : option === "sheet"
        ? gt({ context: "file filter: spreadsheet files" })`Sheets`
        : gt({ context: "file filter: document files" })`Documents`;

  const filters = FILE_FILTERS.map((value) => ({ value, label: filterLabel(value) }));
  if (phone) filters.push({ value: "image", label: gt`Images` }, { value: "pdf", label: gt`PDF` });
  return filters;
}

export function FilesViewSwitch(props: { view: ViewMode; onView: (mode: ViewMode) => void }) {
  const gt = useGT();
  return (
    <Segmented<ViewMode>
      label={gt`View`}
      value={props.view}
      options={(["grid", "list"] as const).map((mode) => ({
        value: mode,
        label: (
          <>
            <PacMorphIcon name={mode === "grid" ? "grid" : "list"} size={14} />
            <span className="sr-only">{mode === "grid" ? gt`Grid view` : gt`List view`}</span>
          </>
        ),
      }))}
      onChange={props.onView}
    />
  );
}

export function FilesViewControls(props: {
  view: ViewMode;
  onView: (mode: ViewMode) => void;
  filter: FileFilter;
  onFilter: (filter: FileFilter) => void;
  options: ReturnType<typeof useFileFilterOptions>;
}) {
  const gt = useGT();
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <FilesViewSwitch view={props.view} onView={props.onView} />
      <div className="hidden @min-[860px]/files:block">
        <Segmented
          label={gt`Filter`}
          value={props.filter}
          options={props.options}
          onChange={props.onFilter}
        />
      </div>
      <div className="@min-[860px]/files:hidden">
        <PacSelect
          label={gt`Filter`}
          value={props.filter}
          options={props.options}
          onChange={props.onFilter}
          width={84}
        />
      </div>
    </div>
  );
}
