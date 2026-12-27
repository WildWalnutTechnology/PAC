import { useGT, useLocale, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleDotIcon,
  CircleXIcon,
  ListFilterIcon,
  SearchIcon,
} from "lucide-react";
import { useRef } from "react";
import {
  pullRequestChecksStatePresentation,
  resolvePullRequestConflict,
  resolvePullRequestState,
  reviewDecisionPresentation,
} from "~/components/pullRequest/pullRequestPresentation";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import { ensureLocalApi } from "~/localApi";
import { rowState, type useProjectTasks } from "../space/ProjectTasks";
import { taskLink } from "../space/projectGit";
import { PhoneDictation } from "./PhoneDictation";

type Model = ReturnType<typeof useProjectTasks>;

function GitRow({ row, date }: { row: Model["rows"][number]; date: Intl.DateTimeFormat }) {
  const gt = useGT();
  const resolve = useMessages();
  const link = taskLink(row.url);
  const issue = "displayKey" in row || ("__typename" in row && row.__typename === "Issue");
  const state = rowState(row);
  const isDraft = "isDraft" in row && !!row.isDraft;
  const status = resolvePullRequestState({ state, isDraft }, resolve);
  const Icon = issue ? CircleDotIcon : status.Icon;
  const updated = new Date(row.updatedAt);
  const shortDate = Number.isNaN(updated.valueOf())
    ? row.updatedAt.slice(0, 10)
    : date.format(updated);
  const head = "headBranch" in row ? row.headBranch : "headRefName" in row ? row.headRefName : null;
  const base = "baseBranch" in row ? row.baseBranch : "baseRefName" in row ? row.baseRefName : null;
  const secondary = [
    issue ? row.author?.login : head && base ? head + " → " + base : head,
    shortDate,
  ]
    .filter(Boolean)
    .join(" · ");
  const details: (string | undefined)[] = [];
  if ("displayKey" in row) {
    if (row.state.name.toLowerCase() !== state && row.state.name !== status.label)
      details.push(row.state.name);
    details.push(...row.labels.map((label) => label.name));
  } else if (!issue) {
    details.push(row.author?.login);
    if ("headBranch" in row) {
      const conflict = resolvePullRequestConflict(row, resolve);
      const review = row.reviewDecision && reviewDecisionPresentation(row.reviewDecision);
      const checks =
        row.checksState && pullRequestChecksStatePresentation(row.checksState, resolve);
      if (conflict) details.push(conflict.label);
      if (review) details.push(resolve(review.label));
      if (checks) details.push(checks.label);
    }
  }
  const tone = isDraft && state === "open" ? "draft" : state;
  return (
    <button
      type="button"
      data-phone-git-row=""
      disabled={!link}
      onClick={() => {
        if (link)
          void ensureLocalApi()
            .shell.openExternal(link)
            .catch(() => {
              toastManager.add({ type: "error", title: gt`Unable to open link.` });
            });
      }}
    >
      <span data-phone-git-tone={tone} className="mt-1">
        <Icon size={20} />
      </span>
      <span className="flex min-w-0 flex-col gap-1">
        <span className="line-clamp-2 leading-5.75 font-semibold wrap-anywhere text-(--pac-touch-ink)">
          <span className="me-3 text-base font-medium text-(--pac-touch-quiet)">
            {"displayKey" in row ? row.displayKey : "#" + row.number}
          </span>
          <span>{row.title}</span>
        </span>
        <span className="truncate">{secondary}</span>
        <span className="flex min-w-0 gap-4">
          <span data-phone-git-tone={tone}>{status.label}</span>
          <span className="truncate">{details.filter(Boolean).join(" · ")}</span>
        </span>
      </span>
      {link && <ArrowUpRightIcon size={17} className="mt-1" />}
    </button>
  );
}

export function PhoneGitTasks({ model, active }: { model: Model; active: boolean }) {
  const gt = useGT();
  const resolve = useMessages();
  const locale = useLocale();
  const date = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });
  const input = useRef<HTMLInputElement>(null);
  const { tab, state, search, all, rows, more, partial, pending, failed } = model;
  const prs = tab === "prs";
  const labels = {
    prs: gt({ context: "Phone project Git" })`Pull requests`,
    issues: gt({ context: "Phone project Git" })`Issues`,
  };
  const filterTitle = (value: Model["state"]) =>
    value === "all"
      ? gt`All`
      : resolvePullRequestState({ state: value, isDraft: false }, resolve).label;
  const searchTitle = prs
    ? gt({ context: "Phone project Git" })`Search pull requests`
    : gt({ context: "Phone project Git" })`Search issues`;
  return (
    <>
      <div data-phone-git-controls="">
        {(["prs", "issues"] as const).map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === tab}
            onClick={() => {
              if (id !== tab) model.selectTab(id);
            }}
          >
            <span className="truncate">{labels[id]}</span>
          </button>
        ))}
        <Menu>
          <MenuTrigger
            render={<button type="button" aria-label={gt`Filter`} className="ms-auto" />}
          >
            <ListFilterIcon size={18} />
            <span className="truncate">{filterTitle(state)}</span>
            <ChevronDownIcon size={15} />
          </MenuTrigger>
          <MenuPopup align="end" side="bottom" data-phone-git-filter="">
            {(["all", "open", "merged", "closed"] as const)
              .filter((id) => id !== "merged" || prs)
              .map((id) => (
                <MenuItem
                  key={id}
                  aria-current={id === state}
                  onClick={() => {
                    if (id !== state) model.selectState(id);
                  }}
                >
                  {filterTitle(id)}
                  {id === state && <CheckIcon className="ms-auto" />}
                </MenuItem>
              ))}
          </MenuPopup>
        </Menu>
      </div>
      <div data-phone-git-search="">
        <SearchIcon size={21} />
        <input
          type="search"
          ref={input}
          className="min-w-0 flex-1 bg-transparent text-(--pac-touch-ink) outline-none"
          aria-label={searchTitle}
          placeholder={searchTitle}
          value={search}
          onChange={(event) => model.setSearch(event.currentTarget.value)}
        />
        {!search ? (
          active && <PhoneDictation key={tab} onText={model.setSearch} />
        ) : (
          <button
            type="button"
            className="grid size-11 place-items-center"
            aria-label={gt`Clear search`}
            onClick={() => {
              model.setSearch("");
              input.current?.focus();
            }}
          >
            <CircleXIcon size={20} />
          </button>
        )}
      </div>
      {all.length > 0 && (
        <p className="mt-5 ms-1 mb-1 text-sm text-(--pac-touch-quiet) tabular-nums">
          {labels[tab]} · {rows.length}
          {more || partial || pending || failed ? "+" : ""}
        </p>
      )}
      {rows.map((row) => (
        <GitRow key={row.url} row={row} date={date} />
      ))}
      {(failed || pending || partial || !rows.length) && (
        <p role="status" className="py-6 text-center text-sm text-(--pac-touch-quiet)">
          {failed || partial
            ? prs
              ? gt({ context: "Phone project Git" })`Pull requests unavailable`
              : gt`Unavailable`
            : pending
              ? gt`Loading…`
              : search || state !== "all" || !prs
                ? gt`No results found`
                : gt({ context: "Phone project Git" })`No pull requests`}
        </p>
      )}
      {more && (
        <button
          type="button"
          className="mx-auto mt-5 flex h-[45px] min-w-32 items-center justify-center gap-2 rounded-full bg-(--pac-touch-sheet) px-5 text-pac-md font-semibold"
          onClick={model.loadMore}
        >
          <ChevronDownIcon size={16} />
          {gt({ context: "Phone project Git" })`Load more`}
        </button>
      )}
    </>
  );
}
