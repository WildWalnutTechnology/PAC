/** Plain search results use the same selection, detail and optimistic edits as folder rows. */
import type { FileEntry, FileRoot, FileSearchResult } from "@t3tools/pac-contracts";
import { part, plural, useGT } from "gt-react";


import { cn } from "~/lib/utils";
import { PacLoaderBlock } from "../cache/PacLoading";
import { usePacCompact } from "../shell/pacPhone";

import { useItemMenuGesture } from "../touch/useItemMenuGesture";
import { fileDisplayName, isAppShortcut, parentPath } from "./files.logic";
import { useLocationLabel } from "./labels";
import { KindIcon, SourceText, useDayStampFormatter } from "./parts";


import { RenameInput } from "./RenameInput";
import type { Listing } from "./useFilesData";

export function SearchResults(props: {
  readonly results: ReadonlyArray<FileEntry & Pick<FileSearchResult, "snippet">>;
  readonly loading: boolean;
  readonly error: Listing["error"];
  readonly onRetry?: () => void;
  readonly now: number;
  readonly roots: ReadonlyArray<FileRoot>;
  readonly renaming: string | null;
  readonly onOpen: (entry: FileEntry) => void;
  readonly onMenu: (entry: FileEntry, point: { readonly x: number; readonly y: number }) => void;
  readonly onRename: (entry: FileEntry, name: string) => Promise<FileEntry | null>;
}) {
  const gt = useGT();
  const compact = usePacCompact();

  const menu = useItemMenuGesture("data-path", props.onMenu);
  const formatDay = useDayStampFormatter(props.now, compact);
  const where = useLocationLabel(props.roots);
  const { results } = props;

  return (
    <div
      data-pac-files-results={(undefined)}
      className={cn("min-h-0 flex-1 overflow-y-auto pb-10", ("px-6 pt-5"))}
    >
      {((
        <div className={cn("text-xs text-muted-foreground", ("mb-3"))}>
          {gt`${plural({ count: results.length }, { "=1": "1 result", other: part`${{ count: results.length }} results` })}`}
        </div>
      ))}
      {props.error ? (
        ((
          <p className="py-16 text-center text-sm text-muted-foreground">{props.error.message}</p>
        ))
      ) : ((props.loading ? (
        <PacLoaderBlock page className="py-16" />
      ) : results.length === 0 ? (
        <p className="py-16 text-center text-sm text-muted-foreground">
          {gt`No files match. Try other words.`}
        </p>
      ) : (
        <ul className="flex flex-col gap-1">
          {results.map((result) => {
            const renaming = props.renaming === result.path;
            const name = fileDisplayName(result);
            const date = formatDay(result.mtime);
            const row = (
              <>
                {((
                  <KindIcon entry={result} size={16} />
                ))}
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  {renaming ? (
                    <RenameInput
                      name={name}
                      keepExtension={result.type !== "dir" && !isAppShortcut(result)}
                      onDone={(name) => void props.onRename(result, name)}
                    />
                  ) : ((
                    <span
                      className={cn("truncate", ("text-sm"))}
                    >
                      {name}
                    </span>
                  ))}
                  <span className="truncate text-xs text-muted-foreground">
                    {result.snippet ?? where(parentPath(result.path))}
                  </span>
                  {(null)}
                </span>
                {((
                  <>
                    <SourceText
                      source={result.type === "dir" ? undefined : result.source}
                      className="w-[150px] shrink-0 text-xs @max-[40rem]/files:hidden"
                    />
                    <span className="w-[96px] shrink-0 text-right text-xs text-muted-foreground @max-[28rem]/files:hidden">
                      {date}
                    </span>
                  </>
                ))}
              </>
            );
            const rowClass = cn(
              "flex min-w-0 flex-1 items-center rounded-lg text-left",
              ("h-12 gap-3 px-3"),
            );
            return (
              <li key={result.path} className="flex min-w-0 items-center">
                {renaming ? (
                  <div className={rowClass}>{row}</div>
                ) : (
                  <>
                    <button
                      type="button"
                      data-path={result.path}
                      {...menu.bind(result, true)}
                      onClick={() => props.onOpen(result)}
                      className={cn(
                        rowClass,
                        "hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                      )}
                    >
                      {row}
                    </button>

                  </>
                )}
              </li>
            );
          })}
        </ul>
      )))}
    </div>
  );
}
