import { useGT } from "gt-react";
import { HouseIcon } from "lucide-react";

import { PacCountBadge } from "../shell/PacCountBadge";
import type { NavigationCounts } from "../shell/PacNavigationBadges";
import { usePacCompact } from "../shell/pacPhone";
import { useTouchNavigation } from "./navigation";
import { useItemMenuGesture } from "./useItemMenuGesture";
import { TouchIcon, type DockSection } from "./TouchIcon";

export function TouchDock({
  side,
  counts,
  onHold,
}: {
  readonly side?: DockSection | null;
  readonly counts: NavigationCounts;
  readonly onHold?: (section: DockSection) => void;
}) {
  const gt = useGT();
  const nav = useTouchNavigation();
  const compact = usePacCompact();
  const hold = useItemMenuGesture<DockSection>("data-touch-app", (section) => onHold?.(section));
  const { chats, bots, work } = counts;
  const sections: readonly [DockSection, string, number][] = [
    [
      "chats",
      compact
        ? gt({ context: "PAC phone tab: conversations" })`Chats`
        : gt({ context: "PAC phone tab: conversations" })`Explore`,
      chats,
    ],
    ["assistants", gt`BOTS`, bots],
    ["work", gt({ context: "PAC phone tab: projects and their sessions" })`Workspace`, work],
    ["files", gt({ context: "PAC phone tab: files" })`Files`, 0],
  ];
  const rail = side !== undefined;
  const Container = rail ? "div" : "nav";
  return (
    <Container
      data-pac-touch-dock={rail ? undefined : ""}
      data-pac-side-dock={rail ? "" : undefined}
      role={rail ? "group" : undefined}
      aria-label={gt`Pac sections`}
    >
      {rail && (
        <button
          type="button"
          onClick={nav.home}
          aria-label={gt({ context: "PAC phone tab: the app desktop" })`Desktop`}
        >
          <HouseIcon size={23} strokeWidth={1.9} />
        </button>
      )}
      {sections.map(([name, label, count]) => (
        <button
          type="button"
          key={name}
          data-pac-touch-tab={name}
          data-touch-app={onHold ? name : undefined}
          {...(onHold ? hold.bind(name, true) : {})}
          aria-current={name === side ? "page" : undefined}
          aria-label={count ? `${label} (${count})` : label}
          onClick={() => nav.section(name)}
          className="relative grid h-full flex-1 place-items-center rounded-xl focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus active:scale-90 motion-safe:transition-transform"
        >
          {compact && !rail ? (
            <span data-phone-dock-icon="">
              <TouchIcon name={name} size={64} />
              <PacCountBadge placement="dock" count={count} />
            </span>
          ) : (
            <>
              <TouchIcon name={name} size={rail ? 39 : 64} />
              <PacCountBadge placement="dock" count={count} />
            </>
          )}
        </button>
      ))}
    </Container>
  );
}
