import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ContextMenuItem, ScopedThreadRef } from "@t3tools/contracts";
import { msg, part, plural } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import { useThreadSelectionStore } from "~/threadSelectionStore";
import type { SidebarThreadSummary } from "~/types";

/** The menu's selection belongs to one visit, including the final clear after the last reply. */
export async function runSelectedThreadAction(
  threads: readonly Pick<SidebarThreadSummary, "environmentId" | "id">[],
  inWorkspace: (ref: ScopedThreadRef) => boolean,
  run: (ref: ScopedThreadRef) => Promise<unknown> | void,
) {
  for (const thread of threads) {
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    if (!inWorkspace(ref)) return;
    await run(ref);
    if (!inWorkspace(ref)) return;
  }
  useThreadSelectionStore.getState().clearSelection();
}

export type PacMultiSelectActionId =
  | "pin"
  | "unpin"
  | "settle"
  | "regenerate-title"
  | "mark-unread"
  | "archive"
  | "delete";

export interface PacMultiSelectMenuState {
  readonly totalCount: number;
  readonly pinnableCount: number;
  readonly unpinnableCount: number;
  readonly settleableCount: number;
  readonly regenerableCount: number;
  readonly markUnreadCount: number;
  readonly archivableCount: number;
  readonly deletableCount: number;
}

export function buildPacMultiSelectMenuItems(
  state: PacMultiSelectMenuState,
  resolve: MessageResolver = m,
): ReadonlyArray<ContextMenuItem<PacMultiSelectActionId>> {
  const items: ContextMenuItem<PacMultiSelectActionId>[] = [];
  if (state.pinnableCount > 0) {
    items.push({
      id: "pin",
      label: resolve(
        msg`Pin ${plural(
          { count: state.pinnableCount },
          {
            one: part`${{ count: state.pinnableCount }} thread`,
            other: part`${{ count: state.pinnableCount }} threads`,
          },
        )}`,
      ),
      icon: "pin",
    });
  }
  if (state.unpinnableCount > 0) {
    items.push({
      id: "unpin",
      label: resolve(
        msg`Unpin ${plural(
          { count: state.unpinnableCount },
          {
            one: part`${{ count: state.unpinnableCount }} thread`,
            other: part`${{ count: state.unpinnableCount }} threads`,
          },
        )}`,
      ),
      icon: "pin-off",
    });
  }
  if (state.settleableCount > 0) {
    items.push({
      id: "settle",
      label: resolve(
        msg`Settle ${plural(
          { count: state.settleableCount },
          {
            one: part`${{ count: state.settleableCount }} thread`,
            other: part`${{ count: state.settleableCount }} threads`,
          },
        )}`,
      ),
      icon: "circle-check",
    });
  }
  if (state.regenerableCount > 0) {
    items.push({
      id: "regenerate-title",
      label: resolve(msg`Regenerate titles (${{ count: state.regenerableCount }})`),
      icon: "refresh-cw",
    });
  }
  if (state.markUnreadCount > 0) {
    items.push({
      id: "mark-unread",
      label: resolve(
        msg`Mark ${plural(
          { count: state.markUnreadCount },
          {
            one: part`${{ count: state.markUnreadCount }} thread`,
            other: part`${{ count: state.markUnreadCount }} threads`,
          },
        )} unread`,
      ),
      icon: "mail-open",
    });
  }

  const hasPriorItems = items.length > 0;
  items.push({
    id: "archive",
    label:
      state.archivableCount > 0 && state.archivableCount < state.totalCount
        ? resolve(
            msg`Archive ${{ archivable: state.archivableCount }} of ${{ total: state.totalCount }} threads`,
          )
        : resolve(
            msg`Archive ${plural(
              { count: state.archivableCount || state.totalCount },
              {
                one: part`${{ count: state.archivableCount || state.totalCount }} thread`,
                other: part`${{ count: state.archivableCount || state.totalCount }} threads`,
              },
            )}`,
          ),
    icon: "archive",
    disabled: state.archivableCount === 0,
    separatorBefore: hasPriorItems,
  });
  items.push({
    id: "delete",
    label: resolve(
      msg`Delete ${plural(
        { count: state.deletableCount },
        {
          one: part`${{ count: state.deletableCount }} thread`,
          other: part`${{ count: state.deletableCount }} threads`,
        },
      )}`,
    ),
    icon: "trash",
    destructive: true,
    disabled: state.deletableCount === 0,
  });
  return items;
}
