import { useGT } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CalendarIcon,
  CheckCircleIcon,
  CheckIcon,
  ChevronLeftIcon,
  CircleXIcon,
  EllipsisIcon,
  FileTypeIcon,
  FilterIcon,
  FolderInputIcon,
  HardDriveIcon,
  HouseIcon,
  LayoutGridIcon,
  ListIcon,
  PlusIcon,
  SearchIcon,
  ShareIcon,
  TagIcon,
  Trash2Icon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { useTouchNavigation } from "../touch/navigation";
import { PhoneDictation } from "../touch/PhoneDictation";
import type { FileFilter, FileSort, SortKey } from "./files.logic";
import type { ViewMode } from "./FilesViewControls";
import { useTags } from "./useFilesData";
import { fileTagLabel } from "./fileColorTags";
import "./phoneFiles.css";

interface PhoneFilesAction {
  readonly label: string;
  readonly run: () => void;
  readonly disabled?: boolean;
}

interface FileSearch {
  readonly value: string;
  readonly label: string;
  readonly placeholder?: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit?: (text: string) => void;
  readonly onInputMount?: ((input: HTMLInputElement | null) => void) | undefined;
  readonly onCancel?: (() => void) | undefined;
}

function SearchField({ search }: { readonly search: FileSearch }) {
  const gt = useGT();
  const { onInputMount } = search;
  return (
    <form
      className="flex min-w-0 flex-1 items-center gap-3"
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        search.onSubmit?.(search.value);
      }}
    >
      <div data-pac-files-search="">
        <SearchIcon size={21} strokeWidth={1.9} />
        <input
          ref={onInputMount}
          type="search"
          enterKeyHint="search"
          aria-label={search.label}
          placeholder={search.placeholder ?? gt`Search`}
          value={search.value}
          onChange={(event) => search.onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.key !== "Escape") return;
            event.preventDefault();
            if (search.value) search.onChange("");
            else search.onCancel?.();
          }}
        />
        {search.value ? (
          <button
            type="button"
            className="grid size-11 shrink-0 place-items-center"
            aria-label={gt`Clear search`}
            onClick={(event) => {
              search.onChange("");
              event.currentTarget.form?.querySelector("input")?.focus();
            }}
          >
            <CircleXIcon size={19} />
          </button>
        ) : (
          <PhoneDictation
            key={String(!!search.onCancel)}
            onText={(text) => {
              const query = text.replaceAll("\n", " ").trim();
              if (!query) return;
              search.onChange(query);
              search.onSubmit?.(query);
            }}
          />
        )}
      </div>
      {search.onCancel && (
        <button type="button" className="h-11 text-(--pac-touch-blue)" onClick={search.onCancel}>
          {gt`Cancel`}
        </button>
      )}
    </form>
  );
}

export function PhoneFilesHeader(props: {
  readonly title: string;
  readonly back?: (() => void) | null;
  readonly viewMode?: ViewMode | null;
  readonly onViewMode?: (mode: ViewMode) => void;
  readonly onSelect?: (() => void) | undefined;
  readonly filter?: FileFilter | null;
  readonly filterOptions?: ReadonlyArray<{ readonly value: FileFilter; readonly label: string }>;
  readonly onFilter?: (filter: FileFilter) => void;
  readonly sort?: FileSort | null;
  readonly onSort?: ((key: SortKey) => void) | undefined;
  readonly search?: FileSearch;
  readonly actions?: ReadonlyArray<PhoneFilesAction>;
  readonly menuActions?: ReadonlyArray<PhoneFilesAction>;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const nav = useTouchNavigation();
  const [showFilters, setShowFilters] = useState(false);
  const options = [
    { key: "name", label: gt`Name`, icon: ArrowUpIcon },
    { key: "kind", label: gt({ context: "file sort order" })`Kind`, icon: FileTypeIcon },
    { key: "mtime", label: gt({ context: "file sort order" })`Date`, icon: CalendarIcon },
    { key: "size", label: gt`Size`, icon: HardDriveIcon },
  ] as const;
  const select = !props.back && props.onSelect;
  const showAction = (action: PhoneFilesAction) => (
    <MenuItem key={action.label} disabled={action.disabled} onClick={action.run}>
      {action.label}
    </MenuItem>
  );

  return (
    <header
      data-pac-phone-files-header=""
      data-pac-files-heading=""
      data-searching={props.search?.onCancel ? "" : undefined}
    >
      {!props.search?.onCancel && (
        <>
          <div data-pac-files-controls="">
            <button
              type="button"
              data-pac-phone-circle=""
              aria-label={select ? gt`Select` : props.back ? gt`Back` : gt`Home`}
              onClick={select || props.back || nav.home}
            >
              {select ? (
                <CheckCircleIcon size={22} strokeWidth={1.8} />
              ) : (
                <ChevronLeftIcon size={22} />
              )}
            </button>
            <span className="flex-1" />
            {props.actions && props.actions.length > 0 && (
              <Menu>
                <MenuTrigger
                  render={<button type="button" data-pac-phone-circle="" aria-label={gt`New`} />}
                >
                  <PlusIcon size={24} strokeWidth={1.8} />
                </MenuTrigger>
                <MenuPopup align="end" data-pac-files-menu="">
                  {props.actions.map(showAction)}
                </MenuPopup>
              </Menu>
            )}
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    data-pac-phone-circle=""
                    aria-label={props.viewMode ? gt`View` : gt`More`}
                  />
                }
              >
                <EllipsisIcon size={23} />
              </MenuTrigger>
              <MenuPopup align="end" data-pac-files-menu="">
                {props.onSelect && (
                  <>
                    <MenuItem onClick={props.onSelect}>
                      {gt`Select`}
                      <CheckCircleIcon />
                    </MenuItem>
                    <MenuSeparator />
                  </>
                )}
                {props.viewMode && (
                  <>
                    <MenuItem onClick={() => props.onViewMode?.("grid")}>
                      {gt`Grid view`}
                      {props.viewMode === "grid" ? <CheckIcon /> : <LayoutGridIcon />}
                    </MenuItem>
                    <MenuItem onClick={() => props.onViewMode?.("list")}>
                      {gt`List view`}
                      {props.viewMode === "list" ? <CheckIcon /> : <ListIcon />}
                    </MenuItem>
                    <MenuSeparator />
                  </>
                )}
                {props.onSort &&
                  options.map(({ key, icon: Icon, label }) => (
                    <MenuItem key={key} onClick={() => props.onSort?.(key)}>
                      {label}
                      {props.sort?.key === key ? (
                        props.sort.descending ? (
                          <ArrowDownIcon />
                        ) : (
                          <ArrowUpIcon />
                        )
                      ) : (
                        <Icon />
                      )}
                    </MenuItem>
                  ))}
                {props.filter && (
                  <MenuItem
                    onClick={() => {
                      if (showFilters) props.onFilter?.("all");
                      setShowFilters(!showFilters);
                    }}
                  >
                    {gt`Filter`}
                    {showFilters ? <CheckIcon /> : <FilterIcon />}
                  </MenuItem>
                )}
                {props.menuActions?.map(showAction)}
                <MenuItem onClick={nav.home}>
                  {gt`Home`}
                  <HouseIcon />
                </MenuItem>
              </MenuPopup>
            </Menu>
          </div>
          <h1>{props.title}</h1>
        </>
      )}
      {props.search && <SearchField search={props.search} />}
      {props.filter && showFilters && (
        <div role="group" aria-label={gt`Filter`} data-pac-files-chips="">
          {props.filterOptions?.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={props.filter === option.value}
              onClick={() => props.onFilter?.(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
      {props.children}
    </header>
  );
}

export function PhoneSelectionBar(props: {
  readonly count: number;
  readonly onSelectAll: () => void;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  return (
    <header data-pac-phone-files-header="" data-pac-files-selection="">
      <button
        type="button"
        data-pac-phone-capsule=""
        onClick={props.onSelectAll}
      >{gt`Select all`}</button>
      <span aria-live="polite" className="min-w-0 flex-1 truncate text-center font-semibold">
        {gt`${{ count: props.count }} selected`}
      </span>
      <button type="button" data-pac-phone-capsule="" onClick={props.onDone}>{gt`Done`}</button>
    </header>
  );
}

export function PhoneSearchOptions(props: {
  readonly scope: string | null;
  readonly searchHere: boolean;
  readonly onScope: (enabled: boolean) => void;
  readonly filter: FileFilter;
  readonly onFilter: (filter: FileFilter) => void;
  readonly options: ReadonlyArray<{ readonly value: FileFilter; readonly label: string }>;
  readonly tag: string | null;
  readonly onTag: (tag: string | null) => void;
  readonly sort: FileSort | null;
  readonly onSort: (key: SortKey) => void;
}) {
  const gt = useGT();
  const tags = useTags();
  const options = props.options;
  return (
    <>
      {props.scope && (
        <div role="group" aria-label={gt`Locations`} data-pac-files-segments="">
          <button
            type="button"
            aria-pressed={!props.searchHere}
            onClick={() => props.onScope(false)}
          >{gt`All locations`}</button>
          <button type="button" aria-pressed={props.searchHere} onClick={() => props.onScope(true)}>
            {props.scope}
          </button>
        </div>
      )}
      <div data-pac-files-chips="" role="group" aria-label={gt`Filter`}>
        <button
          type="button"
          aria-pressed={props.sort?.key === "name"}
          onClick={() => props.onSort("name")}
        >{gt`Name`}</button>
        <Menu>
          <MenuTrigger render={<button type="button" aria-pressed={props.filter !== "all"} />}>
            {props.filter === "all"
              ? gt({ context: "file sort order" })`Kind`
              : options.find((o) => o.value === props.filter)?.label}
          </MenuTrigger>
          <MenuPopup data-pac-files-menu="">
            {options.map(({ value, label }) => (
              <MenuItem key={value} onClick={() => props.onFilter(value)}>
                {label}
                {value === props.filter && <CheckIcon />}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
        <button
          type="button"
          aria-pressed={props.sort?.key === "mtime"}
          onClick={() => props.onSort("mtime")}
        >{gt({ context: "file sort order" })`Date`}</button>
        {tags.data?.tags.length ? (
          <Menu>
            <MenuTrigger render={<button type="button" aria-pressed={!!props.tag} />}>
              {props.tag ? fileTagLabel(props.tag, gt) : gt`Tags`}
            </MenuTrigger>
            <MenuPopup data-pac-files-menu="">
              <MenuItem onClick={() => props.onTag(null)}>
                {gt`All tags`}
                <TagIcon />
              </MenuItem>
              {tags.data.tags.map(({ name }) => (
                <MenuItem key={name} onClick={() => props.onTag(name)}>
                  {fileTagLabel(name, gt)}
                  {name === props.tag && <CheckIcon />}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
    </>
  );
}

export function PhoneSelectionActions(props: {
  readonly disabled: boolean;
  readonly onShare: (() => void) | null;
  readonly onMove: () => void;
  readonly onTrash: () => void;
  readonly onMenu: (point: { readonly x: number; readonly y: number }) => void;
}) {
  const gt = useGT();
  return (
    <div data-pac-phone-capsule="" data-pac-files-actions="" role="group" aria-label={gt`Actions`}>
      {props.onShare && (
        <button type="button" aria-label={gt`Share…`} onClick={props.onShare}>
          <ShareIcon size={22} />
        </button>
      )}
      <button
        type="button"
        disabled={props.disabled}
        aria-label={gt`Move to…`}
        onClick={props.onMove}
      >
        <FolderInputIcon size={22} />
      </button>
      <button
        type="button"
        disabled={props.disabled}
        aria-label={gt`Move to Trash`}
        onClick={props.onTrash}
      >
        <Trash2Icon size={22} />
      </button>
      <button
        type="button"
        disabled={props.disabled}
        aria-label={gt`More actions`}
        aria-haspopup="menu"
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          props.onMenu({ x: rect.left, y: rect.top });
        }}
      >
        <EllipsisIcon size={23} />
      </button>
    </div>
  );
}
