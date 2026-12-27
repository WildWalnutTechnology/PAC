import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { EllipsisIcon, SearchIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Menu, MenuItem, MenuPopup, MenuTrigger, MenuSeparator } from "~/components/ui/menu";
import {
  matchesAppTitle,
  PAC_APP_IDS,
  type DesktopEntry,
  type DesktopTab,
} from "../desktop/desktop.logic";
import { DesktopGlyph, useEntryTitle } from "../desktop/glyphs";
import { pacPagePath } from "../pages.logic";
import { PAC_SPACE_NAME, usePacSpaceEnabled } from "../spaceFeature";
import { TouchIcon } from "./TouchIcon";

export interface TouchAppsProps {
  readonly entries: readonly DesktopEntry[];
  readonly windows: readonly DesktopTab[];
  readonly onOpen: (entry: DesktopEntry) => void;
  readonly onSelectWindow: (id: string) => void;
  readonly onCloseWindow: (tab: DesktopTab) => void;
  readonly onAppearance: () => void;
  readonly onDesktop: () => void;
  readonly onSystem: () => void;
}

export function useTouchAppCells(props: TouchAppsProps, phone = false) {
  const gt = useGT();
  const title = useEntryTitle();
  const router = useRouter();
  const space = usePacSpaceEnabled();
  // buildDesktopIcons has already matched the desktop order to installed apps with a window.
  const cells = props.entries
    .filter((entry) => entry.kind !== "files")
    .map((entry) => ({
      id: entry.id,
      title: title(entry.kind, entry.title),
      aliases: entry.aliases,
      installed: entry.kind === "app",
      icon: (size: number) => (
        <DesktopGlyph
          phone={phone}
          appId={entry.id}
          kind={entry.kind}
          icon={entry.icon}
          size={size}
        />
      ),
      launch: () => props.onOpen(entry),
    }));
  if (space) {
    cells.push({
      id: "pac.space",
      title: PAC_SPACE_NAME,
      aliases: [gt`Space`],
      icon: (size) => <TouchIcon name="space" size={size} />,
      installed: false,
      launch: () => void router.navigate({ to: pacPagePath("space"), search: {} }),
    });
  }
  return cells;
}

export type AppCell = ReturnType<typeof useTouchAppCells>[number];

function AppButton({ cell }: { readonly cell: AppCell }) {
  const gt = useGT();
  return (
    <button
      type="button"
      data-touch-app={cell.id}
      aria-label={cell.title}
      className="flex min-w-0 flex-col items-center gap-2 rounded-2xl active:scale-95 motion-safe:transition-transform"
      onClick={cell.launch}
    >
      {cell.icon(60)}
      <span className="line-clamp-2 w-full text-center text-xs leading-4 font-medium wrap-anywhere">
        {cell.id === PAC_APP_IDS.network ? gt`Network` : cell.title}
      </span>
    </button>
  );
}

export function TouchApps(props: TouchAppsProps) {
  const gt = useGT();
  const router = useRouter();
  const title = useEntryTitle();
  const [query, setQuery] = useState<string | null>(null);
  const [windows, setWindows] = useState(false);
  const cells = useTouchAppCells(props);
  const needle = query?.trim().toLocaleLowerCase() ?? "";
  const shown = cells.filter(
    (item) =>
      !needle ||
      item.id.toLocaleLowerCase().includes(needle) ||
      matchesAppTitle(item.id, item.title, needle, item.aliases),
  );
  const installed = shown.filter((cell) => cell.installed);
  const builtIn = shown.filter((cell) => !cell.installed);
  return (
    <div data-pac-touch-apps="">
      <div className="flex min-h-11 items-center gap-1">
        <h2 className="mr-auto truncate text-pac-mobile-heading leading-9 font-bold">
          {windows ? gt`Open windows` : gt`Apps`}
        </h2>
        {!windows && (
          <button
            type="button"
            className="grid size-11 place-items-center rounded-full"
            aria-label={gt`Search apps`}
            aria-expanded={query !== null}
            onClick={() => setQuery(query === null ? "" : null)}
          >
            {query !== null ? <XIcon size={19} /> : <SearchIcon size={19} />}
          </button>
        )}
        {windows ? (
          <button
            type="button"
            className="h-11 px-2 font-medium"
            onClick={() => setWindows(false)}
          >{gt`Done`}</button>
        ) : (
          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  aria-label={gt`More`}
                  className="grid size-11 place-items-center rounded-full"
                />
              }
            >
              <EllipsisIcon size={21} />
            </MenuTrigger>
            <MenuPopup align="end" side="bottom">
              <MenuItem onClick={() => setWindows(true)}>
                {gt`Open windows`} ({props.windows.length})
              </MenuItem>
              <MenuItem onClick={props.onDesktop}>{gt`Full desktop`}</MenuItem>
              <MenuItem onClick={props.onAppearance}>{gt`Desktop Settings…`}</MenuItem>
              <MenuSeparator />
              <MenuItem onClick={props.onSystem}>{gt`System information`}</MenuItem>
              <MenuItem
                onClick={() => void router.navigate({ to: pacPagePath("create") })}
              >{gt`Applications`}</MenuItem>
              <MenuItem
                onClick={() => void router.navigate({ to: pacPagePath("docs") })}
              >{gt`Documentation`}</MenuItem>
              <MenuItem
                onClick={() => void router.navigate({ to: pacPagePath("computers") })}
              >{gt`Computers`}</MenuItem>
              <MenuItem
                onClick={() => void router.navigate({ to: pacPagePath("settings") })}
              >{gt`Settings`}</MenuItem>
            </MenuPopup>
          </Menu>
        )}
      </div>
      {windows ? (
        <section data-pac-touch-glass="" className="mt-4 divide-y divide-current/10 px-4">
          {!props.windows.length && <p className="py-5 text-sm">{gt`No open windows`}</p>}
          {props.windows.map((tab) => (
            <div className="flex items-center" key={tab.id}>
              <button
                type="button"
                className="flex h-16 min-w-0 flex-1 items-center gap-3 text-left text-sm"
                onClick={() => props.onSelectWindow(tab.id)}
              >
                <DesktopGlyph appId={tab.appId} kind={tab.kind} size={38} />
                <span className="truncate">{tab.title || title(tab.kind, null)}</span>
              </button>
              <button
                type="button"
                className="grid size-11 place-items-center"
                aria-label={gt`Close` + " " + tab.title}
                onClick={() => props.onCloseWindow(tab)}
              >
                <XIcon size={17} />
              </button>
            </div>
          ))}
        </section>
      ) : (
        <>
          {query !== null && (
            <div
              data-pac-touch-glass=""
              className="mt-1 flex h-11 items-center gap-2 rounded-full! px-4"
            >
              <SearchIcon size={16} />
              <input
                type="search"
                className="min-w-0 flex-1 appearance-none bg-transparent text-base outline-none"
                ref={(field) => {
                  if (field && !field.value) field.focus();
                }}
                value={query}
                aria-label={gt`Search apps`}
                placeholder={gt`Search apps`}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
          )}
          {!shown.length && <p className="mt-6 text-sm">{gt`No results`}</p>}
          {installed.length > 0 && (
            <>
              <h3 className="mt-4 px-1 text-sm font-semibold">{gt`Installed`}</h3>
              <div data-pac-touch-grid="">
                {installed.map((cell) => (
                  <AppButton key={cell.id} cell={cell} />
                ))}
              </div>
            </>
          )}
          {builtIn.length > 0 && (
            <>
              <h3 className="mt-4 px-1 text-sm font-semibold">{gt`Built-in`}</h3>
              <div data-pac-touch-grid="">
                {builtIn.map((cell) => (
                  <AppButton key={cell.id} cell={cell} />
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
