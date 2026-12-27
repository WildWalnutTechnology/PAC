import type { DesktopSpace } from "@t3tools/pac-contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { moveRelative } from "../useOrderedDrag";
import { userDesktopSpacesOf, type DesktopCache } from "./desktopStore";

const DesktopOrder = Schema.Array(Schema.String);

export function customDesktopTitle(space: DesktopSpace) {
  return space.title === `Space ${space.number}` ? "" : space.title;
}

export function useDesktopLabel() {
  const gt = useGT();
  const desktop = gt({ context: "PAC section name: the app desktop" })`Desktop`;
  return (space: DesktopSpace, numbered = true) =>
    [numbered ? `${desktop} ${space.number}` : desktop, customDesktopTitle(space)]
      .filter(Boolean)
      .join(" · ");
}

export function useDesktopOrder(key: string | null, cache: DesktopCache) {
  const [order, setOrder] = useLocalStorage(`pac:desktop-order:${key}`, [], DesktopOrder);
  // Keep the server number stable for wallpapers, Agent sessions and panel titles.
  const ranks = new Map(order.map((id, index) => [id, index]));
  const spaces = userDesktopSpacesOf(cache).toSorted(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      (ranks.get(a.spaceId) ?? order.length) - (ranks.get(b.spaceId) ?? order.length),
  );
  const move = (source: string, target: DesktopSpace, after: boolean) => {
    setOrder(
      moveRelative(
        spaces.map((space) => space.spaceId),
        source,
        target.spaceId,
        after,
      ),
    );
  };
  return { spaces, move };
}
