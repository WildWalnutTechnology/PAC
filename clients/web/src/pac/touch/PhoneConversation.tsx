import type { ContextMenuItem } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { useGT, useMessages } from "gt-react";
import { EllipsisIcon } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { openCommandPalette } from "~/commandPaletteBus";
import { useComposerDraftStore, type DraftId } from "~/composerDraftStore";
import { contextMenuSourceOf } from "~/contextMenuSource";
import type { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { readLocalApi } from "~/localApi";
import { formatDayAwareTimestamp } from "~/timestampFormat";
import { hasCreateAppMention } from "../create/appDraft";
import { useDesktopMinute } from "../desktop/useDesktopWidget";
import { usePacComputer } from "../usePacApi";
import { ThemeLogo } from "../shell/ThemeLogo";
import { usePacCompact } from "../shell/pacPhone";
import { DraftGreeting } from "../workspace/DraftGreetingText";
import "./phoneConversation.css";

export function PhoneConversationDate({
  createdAt,
  format,
}: {
  readonly createdAt: string;
  readonly format: TimestampFormat;
}) {
  const messages = useMessages();
  const gt = useGT();
  const compact = usePacCompact();
  const now = useDesktopMinute(!compact);
  if (!compact) return null;
  const label = formatDayAwareTimestamp(createdAt, format, now.getTime(), undefined, messages);
  const today = new Date(createdAt).toDateString() === now.toDateString();
  return (
    <time className="hidden" data-phone-conversation-date="" dateTime={createdAt}>
      {today ? gt`Today` + " " : ""}
      {label}
    </time>
  );
}

type ReadMenu = ReturnType<typeof useThreadActionMenu>["readMenu"];
type ThreadAction = Parameters<NonNullable<ReturnType<ReadMenu>>["run"]>[0];
type HeaderAction =
  | "phone-panel"
  | "phone-parent"
  | "phone-new"
  | "phone-settings"
  | "phone-commands";

/** Keep the server's live thread menu and move the otherwise separate panel toggle into it. */
export function PhoneConversationHeader({
  title,
  project,
  onTogglePanel,
  parent,
  newThread,
  settings,
  readMenu,
  children,
}: {
  readonly title: string | null;
  readonly project?: string | undefined;
  readonly onTogglePanel: (() => void) | null;
  readonly parent: { title: string; open: () => void } | null;
  readonly newThread?: (() => void) | undefined;
  readonly settings?: (() => void) | undefined;
  readonly readMenu: ReadMenu;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  const { computer } = usePacComputer();
  const context = project || computer?.label;
  const showMenu = async (event: MouseEvent<HTMLButtonElement>) => {
    const api = readLocalApi();
    if (!api) return;
    const live = title !== null ? readMenu() : null;
    const items: ContextMenuItem<HeaderAction | ThreadAction>[] = [];
    if (onTogglePanel)
      items.push({ id: "phone-panel", label: gt`Open right panel`, icon: "folder-tree" });
    if (parent)
      items.push({
        id: "phone-parent",
        label: gt`Open parent thread: ${{ title: parent.title }}`,
        icon: "git-branch",
      });
    if (live) items.push(...live.items);
    else {
      if (newThread)
        items.push({ id: "phone-new", label: gt`New chat`, icon: "message-square-plus" });
      if (settings)
        items.push({ id: "phone-settings", label: gt`Project settings`, icon: "settings" });
      items.push({ id: "phone-commands", label: gt`Commands`, icon: "text-search" });
    }
    const rect = event.currentTarget.getBoundingClientRect();
    // Safari does not focus tapped buttons. Give the fallback menu a return target.
    event.currentTarget.focus({ preventScroll: true });
    const chosen = await api.contextMenu.show(
      items,
      { x: rect.left, y: rect.bottom + 8 },
      contextMenuSourceOf(event),
    );
    switch (chosen) {
      case null:
        return;
      case "phone-panel":
        return onTogglePanel?.();
      case "phone-parent":
        return parent?.open();
      case "phone-new":
        return newThread?.();
      case "phone-settings":
        return settings?.();
      case "phone-commands":
        return openCommandPalette();
      default:
        return live?.run(chosen);
    }
  };
  return (
    <div data-pac-phone-chat-header="">
      <div className="flex min-w-0 flex-col items-center">
        <h1 dir="auto" className="max-w-full truncate">
          {title ?? (project ? gt`New task` : gt`New chat`)}
        </h1>
        {title !== null && context && context !== title ? (
          <span dir="auto" className="max-w-full truncate">
            {context}
          </span>
        ) : null}
      </div>
      {children}
      <button
        type="button"
        data-pac-phone-circle=""
        aria-label={gt`More`}
        aria-haspopup="menu"
        onClick={showMenu}
      >
        <EllipsisIcon size={22} strokeWidth={2.4} />
      </button>
    </div>
  );
}

export function PhoneDraftHero({
  draftId,
  project,
  children,
}: {
  readonly draftId: DraftId | null;
  readonly project: boolean;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const prompt = useComposerDraftStore((state) =>
    draftId ? (state.getComposerDraft(draftId)?.prompt ?? "") : "",
  );
  const creatingApp = hasCreateAppMention(prompt);
  return (
    <header data-pac-phone-draft={project ? "work" : "chat"}>
      {children}
      {creatingApp ? (
        <>
          <h1>{gt`What app would you like to build?`}</h1>
          <p>{gt`Try “Make a reading log that shows how much I read each week.”`}</p>
        </>
      ) : !prompt.trim() ? (
        <>
          {project ? null : <ThemeLogo width={98} threeD={false} />}
          <h1>
            <DraftGreeting isChat={!project} />
          </h1>
        </>
      ) : null}
    </header>
  );
}
