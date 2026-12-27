import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { PinIcon, PinOffIcon } from "lucide-react";
import type { KeyboardEvent, PointerEvent, MouseEvent } from "react";
import { useBotDrag, useTileMotion } from "./useBotDrag";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import type { BotRosterItem } from "./botRoster";

const stageSchema = Schema.Array(Schema.String);
const empty: readonly string[] = [];

export function useBotStage(
  items: readonly BotRosterItem[],
  onUnpin: (id: string) => void,
  sectionFor: (id: string, section: string) => boolean,
  assign: (id: string, section: string | null) => void,
) {
  const [order, save] = useLocalStorage("pac.bots.stage.v1", empty, stageSchema);
  const byId = new Map(items.map((item) => [item.id, item]));
  const ids = [...new Set(order)].filter((id) => byId.has(id));
  const pinned = new Set(ids);
  // A menu, reconnect or layout change can temporarily omit rows. Keep their
  // positions until the embedded app reports them again.
  function move(id: string, index: number | null) {
    const others = ids.filter((key) => key !== id);
    const before = index === null ? undefined : others[index];
    save((previous) => {
      const next = previous.filter((key) => key !== id);
      if (index !== null) next.splice(before ? next.indexOf(before) : next.length, 0, id);
      return next;
    });
    if (index === null) onUnpin(id);
  }
  const { root, card, press, drag, suppressClick } = useBotDrag(
    (id, section) =>
      section && sectionFor(id, section) ? section : pinned.has(id) ? "list" : null,
    (id, target) => {
      if (!byId.has(id)) return;
      if (typeof target === "number") move(id, target);
      else if (target === "list") move(id, null);
      else {
        if (pinned.has(id)) save((previous) => previous.filter((key) => key !== id));
        assign(id, target.startsWith("custom:") ? target : null);
      }
    },
  );
  const floating = drag && byId.get(drag.id);
  const preview = ids.slice();
  if (floating && typeof drag?.target === "number") {
    if (pinned.has(floating.id)) preview.splice(preview.indexOf(floating.id), 1);
    preview.splice(drag.target, 0, floating.id);
  }
  const { grid, panel } = useTileMotion(preview, drag?.height);
  function reveal(id: string) {
    requestAnimationFrame(() => {
      const button = root.current?.querySelector<HTMLButtonElement>(
        `[data-pac-bot-row="${CSS.escape(id)}"] > button`,
      );
      button?.focus({ preventScroll: true });
      button?.scrollIntoView({ block: "nearest" });
    });
  }

  function row(id: string) {
    const tile = pinned.has(id);
    return {
      tile,
      toggle: (keyboard: boolean) => {
        move(id, tile ? null : ids.length);
        if (keyboard) reveal(id);
      },
      dragProps: {
        draggable: false,
        onClickCapture(event: MouseEvent) {
          if (event.detail && suppressClick.current) {
            event.preventDefault();
            event.stopPropagation();
          }
        },
        onPointerDown: (event: PointerEvent<HTMLButtonElement>) => press(id, event),
        "aria-keyshortcuts": tile ? "Alt+ArrowLeft Alt+ArrowRight" : undefined,
        onKeyDown(event: KeyboardEvent) {
          if (!tile || !event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight"))
            return;
          event.preventDefault();
          event.stopPropagation();
          const to = ids.indexOf(id) + (event.key === "ArrowLeft" ? -1 : 1);
          if (to >= 0 && to < ids.length) {
            move(id, to);
            reveal(id);
          }
        },
      },
    };
  }
  return {
    root,
    reveal,
    row,
    grid,
    panel,
    card,
    drag,
    floating,
    pinned,
    tiles: preview.map((id) => (pinned.has(id) ? byId.get(id)! : null)),
    hasList: items.length > ids.length,
  };
}

export type StageRow = ReturnType<ReturnType<typeof useBotStage>["row"]>;

export function StageButton({
  tile,
  toggle,
  name,
}: {
  readonly tile: boolean;
  readonly toggle: (keyboard: boolean) => void;
  readonly name: string;
}) {
  const gt = useGT();
  const label = tile ? gt`Unpin` : gt`Pin`;
  const Icon = tile ? PinOffIcon : PinIcon;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            aria-description={name}
            className={cn(
              "absolute right-1 grid size-7 cursor-pointer place-items-center rounded-full text-sidebar-muted-foreground opacity-0 pointer-events-none group-hover/bot:pointer-events-auto group-hover/bot:opacity-100 group-has-[:focus-visible]/bot:pointer-events-auto group-has-[:focus-visible]/bot:opacity-100 hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus pointer-coarse:pointer-events-auto pointer-coarse:opacity-100",
              tile ? "top-0 right-0" : "top-1/2 -translate-y-1/2",
            )}
            onClick={(event) => toggle(event.detail === 0)}
          >
            <Icon size={14} />
          </button>
        }
      />
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}
