import type {
  MemoryItem,
  MemoryItemsPage,
  MemoryProfile,
  MemoryScope,
} from "@t3tools/pac-contracts";
import { useGT, useLocale } from "gt-react";
import {
  AlignLeftIcon,
  BanIcon,
  BotIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleUserRoundIcon,
  EllipsisIcon,
  FilePlus2Icon,
  FolderIcon,
  HistoryIcon,
  HouseIcon,
  ListFilterIcon,
  MessageCircleIcon,
  PanelsTopLeftIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  Settings2Icon,
  SunIcon,
  Trash2Icon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { usePacAccount } from "../shell/accountBridge";
import { useTouchNavigation } from "../touch/navigation";
import type { MemoryDocumentsProps, Section } from "./MemoryDocuments";
import { MemoryEntry, MemoryTimeline } from "./MemoryTimeline";
import { MemoryGraph } from "./MemoryGraph";
import { type LibraryTab, PhoneAiosSearch, PhoneMemoryChrome } from "./PhoneMemoryChrome";
import {
  canWrite,
  itemTitle,
  profileSummary,
  readableDate,
  type ProfileField,
} from "./memoryPalace.logic";
import { useOpenMemoryView } from "./useMemoryNav";
import cover from "./memory-cover.svg";

type Props = MemoryDocumentsProps & {
  tab: LibraryTab;
  setTab: (tab: LibraryTab) => void;
  sections: Section[];
  profile: MemoryProfile | null | undefined;
  events: MemoryItemsPage | undefined;
  loading: boolean;
  failed: boolean;
  name: (scope: MemoryScope) => string;
  groups: { id: string; label: string; list: MemoryScope[] }[];
  edit: (field: ProfileField, text?: string, index?: number, remove?: boolean) => void;
  report: ReactNode;
};

function MemoryRows({
  items,
  onSelect,
  dates = false,
}: {
  items: MemoryItem[];
  onSelect: (item: MemoryItem) => void;
  dates?: boolean;
}) {
  const locale = useLocale();
  return items.map((item, index) => {
    const date = dates && readableDate(item.timestamp, locale);
    const previous = items[index - 1];
    const title = itemTitle(item);
    const Icon = [MessageCircleIcon, PanelsTopLeftIcon, SunIcon, FilePlus2Icon][index % 4]!;
    return (
      <div key={item.uri}>
        {date && (!previous || readableDate(previous.timestamp, locale) !== date) && (
          <p data-aios-caption="">{date}</p>
        )}
        <button type="button" data-aios-record="" onClick={() => onSelect(item)}>
          <span data-aios-symbol={index % 4}>
            <Icon />
          </span>
          <span className="min-w-0 flex-1">
            <strong className="block truncate">{title}</strong>
            <span className="block truncate">
              {item.summary && item.summary !== title
                ? item.summary
                : item.text !== title
                  ? item.text
                  : date}
            </span>
          </span>
          <ChevronRightIcon />
        </button>
      </div>
    );
  });
}

function ScopePicker({
  groups,
  scope,
  name,
  pick,
}: {
  groups: Props["groups"];
  scope: Props["scope"];
  name: Props["name"];
  pick: (id: string) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const term = query.trim().toLocaleLowerCase();
  const results = groups.map((group) => ({
    ...group,
    list: group.list.filter((item) => name(item).toLocaleLowerCase().includes(term)),
  }));
  return (
    <>
      <PhoneAiosSearch label={gt`Search`} value={query} onChange={setQuery} />
      {!results.some((group) => group.list.length) && <p data-aios-caption="">{gt`No results`}</p>}
      {results.map(({ id, label, list }) => {
        if (!list.length) return null;
        const Icon = id === "user" ? CircleUserRoundIcon : id === "project" ? FolderIcon : BotIcon;
        return (
          <section key={id}>
            <p data-aios-caption="">{label}</p>
            <div data-aios-list="">
              {list.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  aria-pressed={scope?.id === item.id}
                  onClick={() => pick(item.id)}
                >
                  <span data-aios-symbol={id}>
                    <Icon />
                  </span>
                  <span className="flex-1 truncate text-left">{name(item)}</span>
                  {scope?.id === item.id && <CheckIcon size={18} />}
                </button>
              ))}
            </div>
          </section>
        );
      })}
    </>
  );
}

function Profile({
  props,
  scope,
  title,
  avatar,
  sources,
}: {
  props: Props;
  scope: MemoryScope;
  title: string;
  avatar: ReactNode;
  sources: () => void;
}) {
  const gt = useGT();
  const { profile, edit, change, sections } = props;
  const writable = canWrite(scope) && profile !== undefined;
  const summary = profileSummary(profile ?? null);
  return (
    <>
      <div data-aios-portrait="">
        {avatar}
        <h2>{title}</h2>
        <p>
          {scope.kind === "user" ? gt`Personal memory` : props.name(scope)}
          {scope.kind !== "bot" && <> · {"EverOS"}</>}
        </p>
      </div>
      {props.report}
      {sections.map(
        ({ label, field, rows }) =>
          rows.length > 0 && (
            <section key={field}>
              <p data-aios-caption="">{label}</p>
              <div data-aios-list="">
                {rows.map(({ text, category, evidence }, index) => (
                  <div key={JSON.stringify([text, index])}>
                    <div className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">
                      {category && <p className="text-sm text-muted-foreground">{category}</p>}
                      {text}
                      {evidence && (
                        <details className="mt-1 text-sm text-muted-foreground">
                          <summary>{gt`View source`}</summary>
                          {evidence}
                        </details>
                      )}
                    </div>
                    {writable && (
                      <button
                        type="button"
                        aria-label={gt`Edit`}
                        onClick={() => edit(field, text, index)}
                      >
                        <PencilIcon size={18} />
                      </button>
                    )}
                    {scope.role !== "viewer" && (
                      <button
                        type="button"
                        aria-label={gt`Delete`}
                        onClick={() => edit(field, text, index, true)}
                      >
                        <Trash2Icon size={18} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          ),
      )}
      {writable && (
        <>
          <p data-aios-caption="">{gt`User profile`}</p>
          <div data-aios-list="">
            <button type="button" onClick={() => edit("explicit_info")}>
              <span data-aios-symbol="">
                <FilePlus2Icon />
              </span>
              {gt`Add fact`}
              <ChevronRightIcon />
            </button>
            {!summary && (
              <button type="button" onClick={() => edit("summary")}>
                <span data-aios-symbol="summary">
                  <AlignLeftIcon />
                </span>
                {gt`Add summary`}
                <ChevronRightIcon />
              </button>
            )}
            <button type="button" onClick={() => edit("do_not_record")}>
              <span data-aios-symbol="activity">
                <BanIcon />
              </span>
              {gt`Exclude topic`}
              <ChevronRightIcon />
            </button>
          </div>
        </>
      )}
      <p data-aios-caption="">{gt`Sources and scope`}</p>
      <div data-aios-list="">
        <button type="button" onClick={sources}>
          <HistoryIcon />
          {gt`View sources`}
          <ChevronRightIcon />
        </button>
        {scope.role !== "viewer" && (
          <>
            {profile && (
              <button type="button" onClick={() => change({ action: "reset", etag: profile.etag })}>
                <RotateCcwIcon />
                {gt`Reset profile`}
                <ChevronRightIcon />
              </button>
            )}
            <button
              type="button"
              className="text-destructive"
              onClick={() => change({ action: "clear" })}
            >
              <Trash2Icon />
              {gt`Clear scope`}
              <ChevronRightIcon />
            </button>
          </>
        )}
      </div>
    </>
  );
}

type Selection = { revision: number; scope: string; item: MemoryItem };
type Panel = "scope" | "profile" | "sources";

export function PhoneMemoryLibrary(props: Props) {
  const gt = useGT();
  const locale = useLocale();
  const open = useOpenMemoryView();
  const navigation = useTouchNavigation();
  const account = usePacAccount();
  const { scope, profile, events, loading, online, revision, change } = props;
  const { tab, setTab } = props;
  const [pane, setPane] = useState<Panel>();
  const [reading, setReading] = useState<Selection>();
  const [node, setNode] = useState<Selection>();
  const [filters, setFilters] = useState(false);
  const valid = (entry: Selection | undefined) =>
    entry && entry.revision === revision && entry.scope === scope?.id ? entry.item : undefined;
  const selected = valid(reading);
  const show = (item: MemoryItem) => {
    if (scope && scope.id === item.scope) setReading({ item, scope: scope.id, revision });
  };
  const items = events?.items ?? [];
  const current = valid(node) ?? items[0];
  const title =
    scope?.kind === "user" ? gt`About me` : scope ? props.name(scope) : gt`Memory library`;
  const avatar = (
    <span data-aios-avatar="">
      {scope?.kind === "user" ? (
        (Array.from(account?.name?.trim() ?? "").at(-1) ?? <CircleUserRoundIcon />)
      ) : scope?.kind === "project" ? (
        <FolderIcon />
      ) : (
        <BotIcon />
      )}
    </span>
  );
  const detail = selected || (scope || pane === "scope" ? pane : undefined);
  const timeline = tab === "library/timeline";
  const graph = tab === "library/graph";
  const back = () => {
    if (selected) setReading(undefined);
    else if (pane) setPane(pane === "sources" ? "profile" : undefined);
    else if (tab !== "library") setTab("library");
    else navigation.home();
  };
  const go = (to: LibraryTab) => {
    if (to === "instructions") open("instructions");
    else setTab(to);
  };
  const add = () => change({ action: "note" });
  const canAdd = scope && canWrite(scope) && online;
  const action = detail ? (
    pane === "profile" && canAdd && !selected ? (
      <button type="button" data-pac-phone-circle="" aria-label={gt`Add memory`} onClick={add}>
        <PlusIcon />
      </button>
    ) : (
      <span />
    )
  ) : timeline ? (
    <button
      type="button"
      data-pac-phone-circle=""
      onClick={() => setFilters(!filters)}
      aria-pressed={filters}
      aria-label={gt`Filter`}
    >
      <ListFilterIcon size={20} />
    </button>
  ) : graph ? (
    <Menu>
      <MenuTrigger data-pac-phone-circle="" aria-label={gt`More`}>
        <EllipsisIcon size={20} />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={props.reload}>{gt`Refresh memories`}</MenuItem>
        <MenuItem onClick={props.settings}>{gt`Memory settings`}</MenuItem>
      </MenuPopup>
    </Menu>
  ) : (
    <button
      type="button"
      data-pac-phone-circle=""
      aria-label={gt`Memory settings`}
      onClick={props.settings}
    >
      <Settings2Icon size={20} />
    </button>
  );
  const headline = selected
    ? gt`Memory details`
    : pane === "scope"
      ? gt`Memory scope`
      : pane === "sources"
        ? gt`Sources`
        : pane === "profile"
          ? gt`User profile`
          : timeline
            ? gt`Timeline`
            : graph
              ? gt`Graph`
              : gt`Memory library`;
  const date = readableDate(profile?.timestamp ?? items[0]?.timestamp ?? null, locale);
  const rows = (list: MemoryItem[]) => <MemoryRows items={list} onSelect={show} dates />;
  return (
    <PhoneMemoryChrome
      page={detail ? "detail" : tab}
      title={headline}
      back={back}
      standalone
      grouped={!!pane && !selected}
      actions={action}
      select={go}
      {...(!detail ? { scope: () => setPane("scope") } : {})}
    >
      {props.notice && (
        <p role="status" data-aios-caption="">
          {props.notice}
        </p>
      )}
      {selected && scope ? (
        <div data-aios-detail="">
          <span data-aios-symbol="">
            <MessageCircleIcon />
          </span>
          <MemoryEntry key={selected.uri} item={selected} scope={scope} change={change} expanded />
        </div>
      ) : pane === "scope" ? (
        <>
          <ScopePicker
            groups={props.groups}
            name={props.name}
            scope={scope}
            pick={(id) => {
              props.select(id);
              setPane(undefined);
              setNode(undefined);
            }}
          />
          <div data-aios-list="">
            <button type="button" disabled={!canAdd} onClick={add}>
              <PlusIcon size={18} />
              {gt`Add memory`}
            </button>
            <button type="button" onClick={props.reload}>
              <RotateCcwIcon size={17} />
              {gt`Refresh memories`}
            </button>
          </div>
          <div data-aios-list="">
            <button type="button" onClick={navigation.home}>
              <HouseIcon />
              {gt`Home`}
              <ChevronRightIcon />
            </button>
          </div>
        </>
      ) : pane === "profile" && scope ? (
        <Profile
          props={props}
          scope={scope}
          title={title}
          avatar={avatar}
          sources={() => setPane("sources")}
        />
      ) : pane === "sources" && scope ? (
        <>
          <div data-aios-list="">
            {props.sections
              .flatMap((section) => section.rows)
              .map(
                (row, index) =>
                  row.evidence && <div key={JSON.stringify([row.text, index])}>{row.evidence}</div>,
              )}
          </div>
          <h2 data-aios-subhead="">{gt`Memory timeline`}</h2>
          {rows(items)}
          {!items.length && <p data-aios-caption="">{gt`No memories here yet.`}</p>}
        </>
      ) : null}
      <div hidden={!!detail} data-aios-library="">
        {scope && !timeline && !graph && (!loading || props.nativeMemory) && (
          <>
            <img data-aios-cover="" src={cover} alt="" draggable={false} />
            <button
              type="button"
              data-aios-about=""
              disabled={loading}
              onClick={() => setPane("profile")}
            >
              {avatar}
              <span className="min-w-0 flex-1 text-left">
                <span className="block truncate">{title}</span>
                <span className="block truncate">
                  {events && gt`${{ count: events.total }} memories`}
                  {date && " · " + date}
                </span>
              </span>
              <ChevronRightIcon />
            </button>
            {props.nativeMemory && <div className="mb-7">{props.nativeMemory}</div>}
          </>
        )}
        {props.settingsNotice && (
          <button data-aios-alert="" type="button" onClick={props.settings}>
            {props.settingsNotice}
          </button>
        )}
        {(props.unavailable || props.failed) && (
          <div role="alert" data-aios-alert="">
            {gt`Could not load memories.`}{" "}
            <button type="button" onClick={props.reload}>{gt`Retry`}</button>
          </div>
        )}
        {!scope || loading ? (
          !props.unavailable && <p data-aios-caption="">{gt`Loading memories…`}</p>
        ) : timeline ? (
          <MemoryTimeline
            key={scope.id}
            scope={scope}
            revision={revision}
            online={online}
            change={change}
            renderItems={rows}
            showFilters={filters}
          />
        ) : graph ? (
          <div data-aios-graph="">
            <button type="button" data-aios-scope="" onClick={() => setPane("scope")}>
              {title}
              <ChevronRightIcon size={18} />
            </button>
            {items.length ? (
              <>
                <MemoryGraph
                  phoneAvatar={avatar}
                  key={scope.id}
                  scope={scope.id}
                  items={items}
                  query=""
                  online={online}
                  onSelect={(item) => setNode({ item, scope: scope.id, revision })}
                />
                {current && <MemoryRows items={[current]} onSelect={show} />}
              </>
            ) : (
              <p data-aios-caption="">{gt`No memories here yet.`}</p>
            )}
          </div>
        ) : (
          <>
            <div data-aios-subhead="">
              <h2>{scope.kind === "bot" ? gt`Past conversations` : gt`Recent memories`}</h2>
              <button
                type="button"
                onClick={() => setTab("library/timeline")}
              >{gt`View all`}</button>
            </div>
            <MemoryRows items={items.slice(0, 3)} onSelect={show} />
            {!items.length && !props.failed && (
              <p data-aios-caption="">{gt`No memories here yet.`}</p>
            )}
          </>
        )}
      </div>
    </PhoneMemoryChrome>
  );
}
