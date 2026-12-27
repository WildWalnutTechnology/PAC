import { appUsage } from "../analytics";
import { useGT } from "gt-react";
import { CornerDownLeftIcon, SearchIcon, XIcon } from "lucide-react";
import { type ReactNode, useId, useState, useRef } from "react";
import { cn } from "~/lib/utils";
import { ThemeLogo } from "../shell/ThemeLogo";
import type { LiveWallpaperId } from "./appearance.logic";
import { WebDesktopStart, type WebDesktopStartProps } from "./WebDesktopStart";
import { useDesktopSearch, type DesktopSearchScope } from "./useDesktopSearch";
import type { DesktopEntry } from "./desktop.logic";

export function useWidgetLabels() {
  const gt = useGT();
  return {
    clock: gt`Clock`,
    work: gt`Work in conversations`,
    system: gt`Work computer`,
    care: gt`Cleanup & memory`,
    bots: gt`BOTS`,
    usage: gt`Usage`,
  };
}

export function widgetTitle(
  id: string,
  visibleIds: readonly string[],
  labels: ReturnType<typeof useWidgetLabels>,
) {
  const kind = id.split(":")[1] as keyof typeof labels;
  const copies = visibleIds.filter((item) => item.split(":")[1] === kind);
  return copies.length > 1 ? labels[kind] + " " + (copies.indexOf(id) + 1) : labels[kind];
}

function HomeLogo({ tone }: { tone: string | undefined }) {
  return (
    <ThemeLogo
      role="img"
      aria-label="PAC"
      data-pac-label-tone={tone ?? "auto"}
      className="block h-8 w-[85px]"
    />
  );
}

function DesktopHomeHeader(props: {
  tone: string | undefined;
  scene: LiveWallpaperId | undefined;
  webStart: WebDesktopStartProps | undefined;
  children: ReactNode;
}) {
  return (
    <header
      data-pac-desktop-home-header=""
      data-pac-search-theme={props.scene}
      data-pac-search-tone={props.tone}
      className="@container relative z-10 flex shrink-0 flex-col items-center gap-5 px-5"
    >
      <HomeLogo tone={props.tone} />
      {props.webStart ? (
        <WebDesktopStart {...props.webStart}>{props.children}</WebDesktopStart>
      ) : (
        props.children
      )}
    </header>
  );
}

// Decorative only. The wallpaper preview must not introduce a second combobox.
export function DesktopSearchPreview(props: { scene: LiveWallpaperId; tone: string | undefined }) {
  const gt = useGT();
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 [container-type:size]">
      <div
        data-pac-search-preview=""
        data-pac-search-theme={props.scene}
        data-pac-search-tone={props.tone}
      >
        <HomeLogo tone={props.tone} />
        <span data-pac-home-control="search">
          <SearchIcon strokeWidth={1.75} />
          {gt`Global search`}
        </span>
      </div>
    </div>
  );
}

export function DesktopHomeSearch(props: {
  scope: DesktopSearchScope | undefined;
  scene: LiveWallpaperId | undefined;
  entries: readonly DesktopEntry[];
  titleOf: (entry: DesktopEntry) => string;
  onOpen: ((entry: DesktopEntry) => void) | undefined;
  tone: string | undefined;
  webStart?: WebDesktopStartProps | undefined;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const list = useId();
  const input = useRef<HTMLInputElement>(null);
  const needle = query.trim();
  const { hits: matches, status } = useDesktopSearch(needle, props);
  const index = Math.min(active, matches.length - 1);
  const open = (hit: (typeof matches)[number]) => {
    setQuery("");
    appUsage(props.scope?.environmentId ?? null).action("desktop_search_result_opened");
    hit.open();
  };
  const label = gt`Global search`;
  return (
    <DesktopHomeHeader tone={props.tone} scene={props.scene} webStart={props.webStart}>
      <div
        className="relative w-full min-w-0 max-w-[600px]"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setQuery("");
        }}
      >
        <div
          data-pac-home-control="search"
          className="flex h-14 cursor-text items-center gap-3 rounded-2xl border px-5 text-pac-fg focus-within:ring-2 focus-within:ring-inset focus-within:ring-pac-focus"
        >
          <label htmlFor={list + "-input"} className="cursor-text">
            <SearchIcon aria-hidden strokeWidth={1.75} className="size-5 shrink-0 opacity-65" />
          </label>
          <input
            id={list + "-input"}
            ref={input}
            role="combobox"
            aria-label={label}
            aria-expanded={Boolean(needle)}
            aria-controls={needle ? list : undefined}
            aria-autocomplete="list"
            aria-activedescendant={needle && index >= 0 ? list + index : undefined}
            className="h-full min-w-0 flex-1 bg-transparent text-base outline-none"
            placeholder={
              label + "  ·  " + [gt`Apps`, gt`Files`, gt`Chats`, gt`Settings`].join(" / ")
            }
            disabled={!props.onOpen}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || !needle) return;
              switch (event.key) {
                case "ArrowDown":
                  if (matches.length) setActive(Math.min(index + 1, matches.length - 1));
                  break;
                case "ArrowUp":
                  setActive(Math.max(0, index - 1));
                  break;
                case "Escape":
                  setQuery("");
                  break;
                case "Enter":
                  if (matches[index]) open(matches[index]);
                  break;
                default:
                  return;
              }
              event.preventDefault();
              event.stopPropagation();
              if (event.key.startsWith("Arrow"))
                requestAnimationFrame(() => {
                  const id =
                    event.target instanceof Element &&
                    event.target.getAttribute("aria-activedescendant");
                  if (id) document.getElementById(id)?.scrollIntoView({ block: "nearest" });
                });
            }}
          />
          {query && (
            <button
              type="button"
              aria-label={gt`Clear search`}
              className="grid size-8 shrink-0 place-items-center rounded-full bg-current/5 hover:bg-current/10"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setQuery("");
                input.current?.focus();
              }}
            >
              <XIcon aria-hidden size={16} />
            </button>
          )}
        </div>
        {needle && (
          <div
            id={list}
            role="listbox"
            aria-label={label}
            className="absolute inset-x-0 top-full mt-2 max-h-[min(45vh,46cqh)] overflow-y-auto overscroll-contain rounded-2xl border border-input bg-popover p-1.5 text-popover-foreground shadow-xl"
          >
            {props.scope?.computerLabel && (
              <p className="truncate px-3 py-1.5 text-xs font-medium opacity-70">
                {props.scope.computerLabel}
              </p>
            )}
            {matches.map((hit, i) => (
              <button
                key={hit.key}
                id={list + i}
                role="option"
                aria-selected={index === i}
                type="button"
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => open(hit)}
                className={cn(
                  "flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm hover:bg-accent",
                  index === i && "bg-accent",
                )}
              >
                <span
                  aria-hidden
                  className="grid size-8 shrink-0 place-items-center [&>svg]:size-5"
                >
                  {hit.icon}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{hit.title}</span>
                  {hit.detail && (
                    <span className="line-clamp-2 break-all text-xs opacity-70">{hit.detail}</span>
                  )}
                </span>
                <span className="max-w-[30%] truncate text-xs opacity-70">{hit.category}</span>
                <CornerDownLeftIcon
                  aria-hidden
                  size={14}
                  className={cn("hidden shrink-0 opacity-60 @sm:block", index !== i && "invisible")}
                />
              </button>
            ))}
            {status ? (
              <p role="status" className="px-3 py-2 text-xs opacity-70">
                {gt`Files`} · {status}
              </p>
            ) : (
              !matches.length && (
                <p
                  role="status"
                  className="px-3 py-2 text-sm opacity-70"
                >{gt`No results found.`}</p>
              )
            )}
          </div>
        )}
      </div>
    </DesktopHomeHeader>
  );
}
