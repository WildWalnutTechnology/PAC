import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { PreviewSessionSnapshot, ScopedThreadRef } from "@t3tools/contracts";
import { faviconUrlForOrigin } from "@t3tools/shared/favicon";
import { useGT, useMessages } from "gt-react";
import { Globe2, Plus, X } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent } from "react";

import { FaviconImage } from "~/components/preview/PreviewFaviconIcon";
import { closePreviewSession } from "~/components/preview/closePreviewSession";
import { openPreviewSession } from "~/components/preview/openPreviewSession";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import { setActivePreviewTab } from "~/previewStateStore";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";

interface ServerBrowserTabBarProps {
  readonly threadRef: ScopedThreadRef;
  readonly sessions: ReadonlyArray<PreviewSessionSnapshot>;
  readonly activeTabId: string | null;
  readonly closingTabIds: ReadonlySet<string>;
  readonly online: boolean;
  readonly dev?: boolean;
}

function tabDisplayInfo(snapshot: PreviewSessionSnapshot, newTabLabel: string) {
  const page = snapshot.navStatus;
  if (page._tag === "Idle") {
    return { title: newTabLabel, url: null, loading: false };
  }
  let host = page.url;
  try {
    host = new URL(page.url).host || page.url;
  } catch {
    // Fall back to the raw URL string when parsing fails.
  }
  return {
    title: page.title.trim().length > 0 ? page.title : host,
    url: page.url,
    loading: page._tag === "Loading",
  };
}

function preventMiddleButtonDefault(event: MouseEvent) {
  if (event.button === 1) event.preventDefault();
}

/** Tab strip for desktop/web headless ServerBrowser windows (e.g. Dev browser). */
export function ServerBrowserTabBar({
  threadRef,
  sessions,
  activeTabId,
  closingTabIds,
  online,
  dev,
}: ServerBrowserTabBarProps) {
  const gt = useGT();
  const messages = useMessages();
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const [opening, setOpening] = useState(false);
  const open = useAtomCommand(previewEnvironment.open);
  const close = useAtomCommand(previewEnvironment.close, "preview close");
  const newTabLabel = gt`New tab`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the active tab DOM node into view when selection changes
  useEffect(() => {
    if (!activeTabId) return;
    tabListRef.current
      ?.querySelector<HTMLElement>("[data-active-tab='true']")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId]);

  const handleNewTab = async () => {
    if (opening || !online) return;
    setOpening(true);
    const result = await openPreviewSession({
      openPreview: open,
      threadRef,
      runtime: "server",
      ...(dev ? { pacDevBrowser: true as const } : {}),
    }).finally(() => setOpening(false));
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not open tab`,
        description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
      });
    }
  };

  const handleCloseTab = (snapshot: PreviewSessionSnapshot) => {
    if (!online || closingTabIds.has(snapshot.tabId)) return;
    void closePreviewSession({
      closePreview: close,
      threadRef,
      tabId: snapshot.tabId,
      snapshot,
    });
  };

  return (
    <div
      data-pac-dev-browser-tabs=""
      className="flex h-9 min-h-9 shrink-0 items-center gap-1 border-b border-border/60 bg-muted/30 px-2"
    >
      <div
        ref={tabListRef}
        role="tablist"
        aria-label={gt`Tabs`}
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        onWheel={(event) => {
          if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
          event.currentTarget.scrollLeft += event.deltaY;
        }}
      >
        {sessions.map((session) => {
          const isActive = session.tabId === activeTabId;
          const isClosing = closingTabIds.has(session.tabId);
          const { title, url, loading } = tabDisplayInfo(session, newTabLabel);
          const tooltip = url && url !== title ? `${title}\n${url}` : title;
          const faviconUrl = faviconUrlForOrigin(url, 32);

          return (
            <div
              key={session.tabId}
              data-active-tab={isActive ? "true" : undefined}
              className={cn(
                "group/tab flex h-7 max-w-52 min-w-24 shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors",
                isActive
                  ? "border-border/80 bg-background text-foreground shadow-2xs"
                  : "border-transparent text-muted-foreground hover:bg-muted/70 hover:text-foreground",
              )}
              onMouseDown={preventMiddleButtonDefault}
              onAuxClick={(event) => {
                if (event.button !== 1) return;
                event.preventDefault();
                handleCloseTab(session);
              }}
            >
              <SharedTooltipTrigger
                render={
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    disabled={isClosing}
                    onClick={() => setActivePreviewTab(threadRef, session.tabId)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none disabled:opacity-50"
                  />
                }
                label={tooltip}
                side="bottom"
              >
                {loading ? (
                  <Spinner className="size-3.5 shrink-0" />
                ) : (
                  <FaviconImage
                    sources={[faviconUrl]}
                    fallback={<Globe2 className="size-3.5 shrink-0 text-muted-foreground" />}
                    className="size-3.5 shrink-0 rounded-sm object-contain"
                  />
                )}
                <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
              </SharedTooltipTrigger>
              <button
                type="button"
                aria-label={`${gt`Close tab`} · ${title}`}
                disabled={!online || isClosing}
                onClick={(event) => {
                  event.stopPropagation();
                  handleCloseTab(session);
                }}
                className={cn(
                  "flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-opacity hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40",
                  isActive
                    ? "opacity-75 hover:opacity-100"
                    : "opacity-0 group-hover/tab:opacity-75 group-focus-within/tab:opacity-75 hover:opacity-100",
                )}
              >
                <X className="size-3" />
              </button>
            </div>
          );
        })}
      </div>

      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={newTabLabel}
            disabled={!online || opening}
            onClick={() => void handleNewTab()}
            className="shrink-0"
          />
        }
        label={newTabLabel}
      >
        <Plus className="size-3.5" />
      </SharedTooltipTrigger>
    </div>
  );
}
