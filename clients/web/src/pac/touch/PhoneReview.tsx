import type { ReviewDiffFileStat, ReviewDiffPreviewSource } from "@t3tools/contracts";
import { part, plural, useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EllipsisIcon,
  FileCodeIcon,
  FilesIcon,
  FolderIcon,
  GitBranchIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { Dialog, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { PhoneDiffCount } from "./PhoneProjectCard";
import { PhoneLibraryBar } from "./TouchStatus";

export type ReviewWorkspace = {
  name: string;
  projects: readonly { key: string; title: string }[];
  select: (key: string) => void;
};

export function PhoneReviewHeading({
  work,
  refresh,
  changeBranch,
}: {
  work: ReviewWorkspace | undefined;
  changeBranch: (() => void) | undefined;
  refresh: () => void;
}) {
  const gt = useGT();
  const action = (
    <button type="button" aria-label={gt`Refresh`} data-pac-phone-circle="" onClick={refresh}>
      <RefreshCwIcon size={20} />
    </button>
  );
  if (!work)
    return (
      <header className="mt-3 flex items-center justify-between gap-2">
        <h2 data-work-section="">{gt`Review scope`}</h2>
        {changeBranch ? (
          <button
            type="button"
            className="min-h-11 text-base text-(--pac-touch-blue)"
            onClick={changeBranch}
          >{gt`Switch branch`}</button>
        ) : (
          action
        )}
      </header>
    );
  return (
    <header className="-mx-(--work-inset)">
      <PhoneLibraryBar>{action}</PhoneLibraryBar>
      <h1 data-work-title="" className="ms-[23px] mt-2">{gt({
        context: "iPhone workspace Git changes",
      })`Changes`}</h1>
    </header>
  );
}

function parts(path: string) {
  const names = path.split("/");
  const title = names.pop();
  return { title, directory: names.join("/") };
}

function ReviewSheet({
  file,
  index,
  count,
  select,
  viewed,
  toggle,
  children,
  refresh,
}: {
  file: ReviewDiffFileStat;
  index: number;
  count: number;
  select: (index: number | null) => void;
  viewed: boolean;
  toggle: () => void;
  children: ReactNode;
  refresh: () => void;
}) {
  const gt = useGT();
  const { title, directory } = parts(file.path);
  return (
    <Dialog open onOpenChange={(open) => !open && select(null)}>
      <DialogPopup variant="fullscreen" showCloseButton={false} data-phone-review-sheet="">
        <header className="flex min-h-14 items-center gap-3 px-4">
          <button
            type="button"
            aria-label={gt`Back`}
            data-pac-phone-circle=""
            onClick={() => select(null)}
          >
            <ChevronLeftIcon size={21} />
          </button>
          <div className="min-w-0 flex-1 text-center">
            <DialogTitle>
              <span data-work-body="" className="block truncate">
                {title}
              </span>
            </DialogTitle>
            <div data-work-time="" className="text-muted-foreground">
              {index + 1} / {count}
            </div>
          </div>
          <Menu>
            <MenuTrigger
              render={<button type="button" data-pac-phone-circle="" aria-label={gt`More`} />}
            >
              <EllipsisIcon size={22} />
            </MenuTrigger>
            <MenuPopup side="bottom" align="end">
              <MenuItem onClick={refresh}>{gt`Refresh`}</MenuItem>
              <MenuItem onClick={toggle}>
                {viewed ? gt`Mark as unviewed` : gt`Mark as viewed`}
              </MenuItem>
            </MenuPopup>
          </Menu>
        </header>
        <div key={file.path} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="mx-5 flex min-h-[75px] items-center gap-3 border-b border-border py-3">
            <FolderIcon size={17} className="shrink-0 text-muted-foreground" />
            <div
              data-work-secondary=""
              className="min-w-0 flex-1 wrap-anywhere text-muted-foreground"
            >
              {file.previousPath && file.previousPath !== file.path
                ? file.previousPath + " → " + file.path
                : directory.split("/").join(" / ") || file.path}
            </div>
            <PhoneDiffCount {...file} />
          </div>
          <div className="mt-6">{children}</div>
        </div>
        <footer data-work-safe="" className="flex items-center gap-3 px-5 pt-3">
          <button
            type="button"
            data-pac-phone-capsule=""
            className="grid size-14 place-items-center disabled:opacity-40"
            disabled={index === 0}
            aria-label={gt`Previous file`}
            onClick={() => select(index - 1)}
          >
            <ChevronLeftIcon size={22} />
          </button>
          <button
            type="button"
            data-work-primary=""
            className="min-w-0 flex-1"
            aria-pressed={viewed}
            onClick={toggle}
          >
            <CheckIcon size={19} />
            {viewed ? gt`Viewed` : gt`Mark as viewed`}
          </button>
          <button
            type="button"
            data-pac-phone-capsule=""
            className="grid size-14 place-items-center disabled:opacity-40"
            disabled={index + 1 === count}
            aria-label={gt`Next file`}
            onClick={() => select(index + 1)}
          >
            <ChevronRightIcon size={22} />
          </button>
        </footer>
      </DialogPopup>
    </Dialog>
  );
}

export function PhoneReviewProject({
  work,
  branch,
}: {
  work: ReviewWorkspace;
  branch: string | undefined;
}) {
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            data-work-body=""
            className="flex min-h-11 w-full min-w-0 items-center gap-2 text-start"
            aria-label={gt`Choose a project`}
          />
        }
      >
        <GitBranchIcon size={21} className="shrink-0" />
        <span className="truncate">{branch || work.name}</span>
        <ChevronDownIcon size={15} className="shrink-0" />
        {branch && (
          <span
            data-work-secondary=""
            className="ms-auto max-w-[40%] truncate text-muted-foreground"
          >
            {work.name}
          </span>
        )}
      </MenuTrigger>
      <MenuPopup align="start" side="bottom">
        {work.projects.map(({ key, title }) => (
          <MenuItem key={key} onClick={() => work.select(key)}>
            {title}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

export function PhoneReviewFiles({
  source,
  selected,
  select,
  children,
  refresh,
  workspace,
}: {
  source: ReviewDiffPreviewSource;
  selected: string | null;
  select: (path: string | null) => void;
  children: ReactNode;
  refresh: () => void;
  workspace: boolean;
}) {
  const gt = useGT();
  const [viewed, setViewed] = useState<ReadonlySet<string>>(() => new Set());
  const [limit, setLimit] = useState(60);
  const files = source.files ?? [];
  const count = files.length;
  const firstUnviewed = files.findIndex((file) => !viewed.has(file.path));
  const action = !workspace
    ? gt`Open line-by-line diff`
    : viewed.size === 0
      ? gt`Start review`
      : firstUnviewed < 0
        ? gt`Review again`
        : gt`Continue review`;
  const index = files.findIndex((file) => file.path === selected);
  const current = files[index];
  const totals = files.reduce(
    (stats, file) => {
      stats.additions += file.additions;
      stats.deletions += file.deletions;
      return stats;
    },
    { additions: 0, deletions: 0 },
  );
  const open = (index: number | null) =>
    select(index !== null ? (files[index]?.path ?? null) : null);
  return (
    <>
      <button
        type="button"
        className="flex min-h-[78px] items-center gap-3 rounded-3xl bg-(--pac-touch-sheet) px-4 py-3 text-start"
        onClick={() => open(0)}
      >
        <FilesIcon className="shrink-0" size={22} />
        <span className="min-w-0 flex-1">
          <span
            data-work-lead=""
            className="block"
          >{gt`${plural({ count }, { "=1": "1 file changed", other: part`${{ count }} files changed` })}`}</span>
          <span className="mt-0.5 block text-sm text-muted-foreground">{gt`View diff`}</span>
        </span>
        <PhoneDiffCount {...totals} />
        <ChevronRightIcon size={15} className="shrink-0 text-muted-foreground" />
      </button>
      <button type="button" data-work-primary="" onClick={() => open(Math.max(0, firstUnviewed))}>
        {workspace && firstUnviewed < 0 ? (
          <CheckIcon size={19} />
        ) : (
          <PullRequestGlyph.pullRequest size={19} />
        )}
        <span className="min-w-0 wrap-anywhere">{action}</span>
        {workspace && viewed.size > 0 && (
          <span className="shrink-0 text-sm tabular-nums">
            {viewed.size} / {count}
          </span>
        )}
      </button>
      <ul data-phone-review-files="">
        {files.slice(0, limit).map((file) => {
          const { title, directory } = parts(file.path);
          return (
            <li key={file.path}>
              <button
                type="button"
                className="flex min-h-[92px] w-full items-center gap-3 text-start"
                onClick={() => select(file.path)}
              >
                <span className="grid size-9.5 shrink-0 place-items-center rounded-xl text-white">
                  {viewed.has(file.path) ? (
                    <CheckIcon size={22} aria-label={gt`Viewed`} />
                  ) : (
                    <FileCodeIcon size={22} />
                  )}
                </span>
                <span className="flex min-h-[92px] min-w-0 flex-1 items-center gap-2 border-b border-border">
                  <span className="min-w-0 flex-1">
                    <span data-work-lead="" className="block truncate">
                      {title}
                    </span>
                    {directory && (
                      <span className="mt-1 block truncate text-sm text-muted-foreground">
                        {directory}
                      </span>
                    )}
                  </span>
                  <PhoneDiffCount {...file} />
                  <ChevronRightIcon size={15} className="shrink-0 text-muted-foreground" />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {count > limit && (
        <button
          type="button"
          className="min-h-11 text-(--pac-touch-blue)"
          onClick={() => setLimit(limit + 60)}
        >{gt`Show more`}</button>
      )}
      {current && (
        <ReviewSheet
          file={current}
          index={index}
          count={count}
          select={open}
          refresh={refresh}
          viewed={viewed.has(current.path)}
          toggle={() =>
            setViewed((previous) => {
              const next = new Set(previous);
              if (next.has(current.path)) next.delete(current.path);
              else next.add(current.path);
              return next;
            })
          }
        >
          {children}
        </ReviewSheet>
      )}
    </>
  );
}
