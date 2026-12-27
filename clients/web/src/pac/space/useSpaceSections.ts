import type { SpaceSummary } from "@t3tools/pac-contracts";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useWorkCategories, workCategoryLayout } from "../shell/WorkCategories";
import type {
  PacProjectNode,
  PacSidebarProject,
  PacSidebarThread,
} from "../shell/workspaceSidebar.logic";

const Flags = Schema.Record(Schema.String, Schema.Boolean);

type Item<P extends PacSidebarProject, T extends PacSidebarThread> = {
  readonly key: string;
  readonly title: string;
} & ({ readonly node: PacProjectNode<P, T> } | { readonly space: SpaceSummary });

export function useSpaceSections<P extends PacSidebarProject, T extends PacSidebarThread>(
  userKey: string,
  projects: readonly PacProjectNode<P, T>[],
  additionalSpaces: readonly SpaceSummary[],
  host: string | undefined,
  order: readonly string[],
  isCollapsed: (id: string) => boolean,
) {
  const groups = useWorkCategories(userKey);
  // Only standalone and shared spaces lack a workspace project to pin.
  const [pins, setPins] = useLocalStorage(`pac:space-pins:${userKey}`, {}, Flags);
  const items: Item<P, T>[] = projects.map((node) => ({
    key: node.key,
    title: node.project.title,
    node,
  }));
  for (const space of additionalSpaces) {
    items.push({ key: JSON.stringify([host, space.id]), title: space.name, space });
  }
  const ranks = new Map(order.map((key, index) => [key, index]));
  items.sort(
    (left, right) => (ranks.get(left.key) ?? order.length) - (ranks.get(right.key) ?? order.length),
  );
  const pinned = (item: Item<P, T>) =>
    "node" in item ? item.node.project.pinnedAt != null : pins[item.key] === true;
  const sections = workCategoryLayout(groups, items, isCollapsed, pinned);
  return { groups, items, sections, pinned, setPins };
}
