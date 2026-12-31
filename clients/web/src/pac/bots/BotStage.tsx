import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { PinIcon, PinOffIcon } from "lucide-react";
import type { ReactNode, KeyboardEvent, PointerEvent, MouseEvent } from "react";
import { useBotDrag, useTileMotion } from "./useBotDrag";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import type { BotRosterItem } from "./botRoster";

const stageSchema = Schema.Array(Schema.String);
const empty: readonly string[] = [];

export interface StageDefaults {
  pins: readonly string[];
  onTouchLift?: () => void;
  changed: (id: string, pinned: boolean) => void;
}

export function useBotStage(
  items: readonly BotRosterItem[],
  onUnpin: (id: string) => void,
  sectionFor: (id: string, section: string) => boolean,
  assign: (id: string, section: string | null) => void,
  pair: (source: string, other: string) => void,
  defaults?: StageDefaults,
) {
  const [order, save] = useLocalStorage("pac.bots.stage.v1", empty, stageSchema);
  const byId = new Map(items.map((item) => [item.id, item]));
  const ids = [...new Set([...order, ...(defaults?.pins ?? [])])].filter((id) => byId.has(id));
  const pinned = new Set(ids);
  // A menu, reconnect or layout change can temporarily omit rows. Keep their
  // positions until the embedded app reports them again.
  function move(id: string, index: number | null, expand = true) {
    const others = ids.filter((key) => key !== id);
    const before = index === null ? undefined : others[index];
    save((previous) => {
      const next = [...new Set([...previous, ...(defaults?.pins ?? [])])].filter(
        (key) => key !== id,
      );
      if (index !== null) next.splice(before ? next.indexOf(before) : next.length, 0, id);
      return next;
    });
    defaults?.changed(id, index !== null);
    if (index === null && expand) onUnpin(id);
  }
  const { root, card, press, drag, suppressClick } = useBotDrag(
    (id, section) =>
      section && sectionFor(id, section) ? section : pinned.has(id) ? "list" : null,
    (id, target) => {
      if (!byId.has(id)) return;
      if (typeof target === "number") move(id, target);
      else if (typeof target === "object") {
        if (!byId.has(target.pair) || pinned.has(target.pair)) return;
        if (pinned.has(id)) move(id, null, false);
        pair(id, target.pair);
      } else if (target === "list") move(id, null);
      else {
        if (pinned.has(id)) move(id, null, false);
        assign(id, target.startsWith("custom:") ? target : null);
      }
    },
    defaults?.onTouchLift,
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
        `[data-pac-bot-row="${CSS.escape(id)}"] > button, [data-pac-touch-bot="${CSS.escape(id)}"]`,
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
        onPointerDown: (event: PointerEvent<HTMLButtonElement>, canDrag = true) => {
          if (canDrag) press(id, event);
          else suppressClick.current = false;
        },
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
    move,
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

export function BotStageGrid({
  stage,
  renderRow,
}: {
  stage: ReturnType<typeof useBotStage>;
  renderRow: (item: BotRosterItem) => ReactNode;
}) {
  const { drag, grid, panel, pinned } = stage;
  const overStage = typeof drag?.target === "number";
  return (
    <div
      data-pac-bot-stage=""
      ref={panel}
      style={{ height: drag?.height }}
      className={cn(
        "mx-2 shrink-0 overflow-x-hidden overflow-y-auto overscroll-contain rounded-xl",
        stage.hasList ? "max-h-[55%]" : "max-h-[calc(100%-7rem)]",
        overStage && "bg-sidebar-row-active",
      )}
    >
      {pinned.size > 0 && (
        <ul
          ref={grid}
          className="relative grid grid-cols-3 gap-x-1 gap-y-2 py-2 @[340px]:grid-cols-4"
        >
          {stage.tiles.map((tile) =>
            tile ? (
              renderRow(tile)
            ) : (
              <li key="gap" aria-hidden className="flex flex-col items-center gap-0.5 py-1">
                <span className="aspect-square w-full max-w-[68px]" />
                <span className="h-4" />
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  );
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
