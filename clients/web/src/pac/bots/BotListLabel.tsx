
import { BotAvatar, buddyStateOf } from "@pac/mascot";
import { CrownIcon, UsersIcon } from "lucide-react";
import { useGT } from "gt-react";
import { cn } from "~/lib/utils";
import { PacStatusDot } from "../shell/PacStatusDot";
import { BotGroupAvatar } from "./BotGroupAvatar";
import type { BotRosterItem } from "./botRoster";

export function BotListLabel({
  item,
  lead,
  menus,
  waiting,
  phone,
}: {
  item: BotRosterItem;
  lead?: boolean;
  menus?: boolean;
  waiting?: boolean | undefined;
  phone?: boolean;
}) {
  const gt = useGT();
  const preview =
    item.preview || (menus ? gt`No messages yet` : item.kind === "group" ? gt`Chat` : gt`Bot`);
  return (
    <>
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span
          className={cn(
            "truncate text-sm",
            item.unread ? "font-semibold" : "font-medium",
            phone && "flex items-center",
          )}
        >
          {lead && (
            <CrownIcon
              aria-label={gt`Supervisor`}
              size={14}
              className="mr-1 inline-block align-text-bottom text-sidebar-muted-foreground"
            />
          )}
          {phone ? item.name : item.name}
        </span>
        <span className="truncate text-pac-sm leading-4.5 text-sidebar-muted-foreground">
          {phone ? preview : preview}
        </span>
      </span>
      {waiting ? (
        <PacStatusDot status="decision" />
      ) : item.busy ? (
        <PacStatusDot status="running" />
      ) : item.unread ? (
        <span aria-hidden className="mx-0.5 size-2 shrink-0 rounded-full bg-pac-running-blue" />
      ) : null}
    </>
  );
}

export function Portrait({
  item,
  tile,
  floating = false,
  touch = false,
}: {
  item: BotRosterItem;
  tile: boolean;
  floating?: boolean;
  touch?: boolean;
}) {
  const avatar = item.avatar || (item.character ? `cast:${item.character}` : null);
  const pose = buddyStateOf(item.pose ?? (item.busy ? "running" : "idle"));
  return (
    <span
      data-phone-bot-portrait={touch && tile ? "" : undefined}
      className={cn(
        "pointer-events-none relative grid shrink-0 place-items-center text-sidebar-muted-foreground",
        tile
          ? "aspect-square w-full max-w-[68px] [&>:first-child]:size-full! [&>svg:first-child]:-translate-y-0.5 [&>svg:first-child]:scale-110"
          : "size-9",
      )}
    >
      {item.kind === "group" ? (
        item.members?.length ? (
          <BotGroupAvatar members={item.members} size={tile ? 76 : 36} />
        ) : (
          <span className="grid place-items-center">
            <UsersIcon size={tile ? 38 : 22} />
          </span>
        )
      ) : (
        <BotAvatar
          bot={{ botId: item.id, name: item.name, avatar }}
          size={tile ? 76 : 36}
          state={pose}
          motion={!touch}
          interactive={!floating && !touch}
          follow={!floating && !touch}
          stage={tile}
        />
      )}
      {tile && !floating && (item.busy || item.unread) && (
        <span className="absolute right-0.5 bottom-0.5 grid size-3 place-items-center rounded-full bg-sidebar">
          {item.busy ? (
            <PacStatusDot status="running" />
          ) : (
            <span className="size-2.5 rounded-full bg-pac-running-blue" />
          )}
        </span>
      )}
    </span>
  );
}
