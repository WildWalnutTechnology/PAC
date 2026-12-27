import { useGT } from "gt-react";
import {
  CheckIcon,
  CircleAlertIcon,
  HandIcon,
  LoaderCircleIcon,
  MonitorIcon,
  PanelsTopLeftIcon,
  PlusIcon,
} from "lucide-react";
import { use } from "react";
import { MenuItem } from "~/components/ui/menu";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { DesktopPickerActions } from "../desktop/DesktopSessions";
import { useDesktopOrder, useDesktopLabel } from "../desktop/useDesktopOrder";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  selectDesktopSpace,
  userActiveSpaceOf,
  useDesktopCache,
  useDesktopSync,
} from "../desktop/desktopStore";
import { useSpaceTasks } from "../desktop/useSpaceTasks";
import { usePacApiFor } from "../usePacApi";
import { APP_DESKTOP_SURFACE, type PacPanelSurfaces } from "./panelSurfaces";

export function PanelDesktops({
  desktop,
}: {
  readonly desktop: NonNullable<PacPanelSurfaces["desktop"]>;
}) {
  const gt = useGT();
  const { computer, threadRef } = desktop;
  const id = computer.environmentId;
  const api = usePacApiFor(id);
  const online = computer.status === "online";
  useDesktopSync(online ? api : null, id, { stateOnly: true });
  const cache = useDesktopCache(id);
  const { spaces } = useDesktopOrder(id, cache);
  const desktopLabel = useDesktopLabel();
  const picker = use(DesktopPickerActions);
  const hasRail = useMediaQuery("(min-width: 48rem)");
  const current = userActiveSpaceOf(cache)?.spaceId;
  const taskStatus = useSpaceTasks(online && spaces.some((space) => space.agent) ? id : null);
  if (!online || (!cache.state && !cache.desktops)) return null;
  const choices = spaces
    .filter((space) => !hasRail || space.spaceId !== current)
    .map((space) => {
      const active = current === space.spaceId;
      const status = taskStatus(space);
      const title = desktopLabel(space, spaces.length > 1);
      const hint =
        status === "waiting-input"
          ? gt`Needs attention`
          : status === "running"
            ? gt`Running`
            : status === "takeover"
              ? gt`You are in control`
              : null;
      const name = space.agent?.taskTitle;
      const description = [title, name, hint].filter(Boolean).join(" · ");
      const open = () => {
        if (!active || space.agent) void selectDesktopSpace(api, id, space.spaceId);
        useRightPanelStore.getState().openPacApp(threadRef, { appId: APP_DESKTOP_SURFACE, title });
      };
      return (
        <MenuItem
          key={space.spaceId}
          aria-current={!hasRail && active}
          aria-label={description}
          title={description}
          onClick={open}
        >
          <MonitorIcon className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{title}</span>
          {status === "running" && (
            <LoaderCircleIcon className="size-3.5 motion-safe:animate-spin text-muted-foreground" />
          )}
          {status === "waiting-input" && <CircleAlertIcon className="size-3.5 text-pac-warn" />}
          {status === "takeover" && <HandIcon className="size-3.5 text-muted-foreground" />}
          {active && !hasRail && <CheckIcon className="size-3.5 text-foreground" />}
        </MenuItem>
      );
    });
  return (
    <>
      {choices}
      {picker && (
        <>
          <MenuItem onClick={() => picker.current?.(id, "create")}>
            <PlusIcon className="size-4" />
            {gt`New desktop`}
          </MenuItem>
          <MenuItem onClick={() => picker.current?.(id, "overview")}>
            <PanelsTopLeftIcon className="size-4" />
            {gt`Desktop overview`}
          </MenuItem>
        </>
      )}
    </>
  );
}
