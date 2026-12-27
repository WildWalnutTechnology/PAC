import { useGT } from "gt-react";
import {
  ChevronRightIcon,
  EllipsisIcon,
  GitBranchIcon,
  MessageSquareIcon,
  PlusIcon,
  SearchIcon,
} from "lucide-react";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { SPACE_SESSION_GROUP } from "../space/spaceWorkTree.logic";
import { SpaceTimeRuler } from "../space/SpaceTimeRuler";
import type { SpaceNode } from "../space/spaceOverview.types";
import type { ProjectExplorer } from "./PhoneProjectExplorer";
import type { TouchProjectProps } from "./TouchProjectOverview";
import { taskGroup } from "./taskGroups";

export function PhoneWorkTree(props: TouchProjectProps & { explorer: ProjectExplorer }) {
  const gt = useGT();
  const { explorer } = props;
  const { clock, snapshot, pending, result, session } = explorer.presentation;
  const active = session ? snapshot.nodes.get(session) : undefined;
  const root = active?.sessionRootId ?? session;
  const roots = snapshot.roots.filter((node) => !node.archivedSession);
  const selected = roots.find((node) => node.id === root);
  const ordered = selected ? [selected, ...roots.filter((node) => node !== selected)] : roots;
  const title = result?.title || active?.label;
  const summary = result?.body;
  const busy = pending || props.loading;
  const row = (node: SpaceNode, branch: boolean) => {
    const group = clock.at === null ? taskGroup(node.threadStatus ?? "idle") : null;
    const status =
      group === "running"
        ? gt`Running`
        : group === "attention"
          ? gt`Needs your attention`
          : group === "review"
            ? gt`Ready to review`
            : undefined;
    const model = snapshot.models.get(node.id) ?? node.model;
    const Icon = branch ? GitBranchIcon : MessageSquareIcon;
    return (
      <button
        type="button"
        key={node.id}
        data-phone-work-node={group ?? "idle"}
        aria-current={node.id === session ? "true" : undefined}
        className="flex min-h-15 w-full items-center gap-3 rounded-2xl px-3 py-3 text-start"
        onClick={() => props.onOpen(node)}
      >
        <Icon size={branch ? 17 : 20} className="shrink-0" />
        <span className="min-w-0 flex-1">
          <span data-work-session="" className="block truncate font-medium">
            {node.label}
          </span>
          {(model || status) && (
            <span data-work-time="" className="mt-1 block truncate text-muted-foreground">
              {[model, status].filter(Boolean).join(" · ")}
            </span>
          )}
        </span>
        <ChevronRightIcon size={16} className="shrink-0 text-muted-foreground" />
      </button>
    );
  };

  return (
    <div className="@container/work min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both overscroll-contain pb-(--work-overlay)">
      <section data-phone-ruler="" aria-label={gt`Work timeline`}>
        {clock.moments.length > 0 && (
          <SpaceTimeRuler
            decisions={clock.byTime}
            captions={clock.captions}
            moments={clock.moments}
            at={clock.at}
            onChange={explorer.setStop}
          />
        )}
        <div aria-live="polite" aria-busy={pending} className="px-6 pt-2 pb-5 text-center">
          {title && (
            <h2 data-work-project-title="" className="line-clamp-2 text-balance">
              {title}
            </h2>
          )}
          {pending ? (
            <div aria-hidden className="mx-auto mt-2 h-4 w-44 rounded bg-current opacity-10" />
          ) : summary && summary !== title ? (
            <p
              data-work-secondary=""
              className="mt-2 line-clamp-3 text-pretty wrap-anywhere text-muted-foreground"
            >
              {summary}
            </p>
          ) : (
            !title && (
              <p className="py-6 text-sm text-muted-foreground">
                {busy ? gt`Loading…` : gt`No dated work records yet.`}
              </p>
            )
          )}
          {props.warning && (
            <p role="status" className="mt-2 text-sm text-muted-foreground">
              {props.warning}
            </p>
          )}
        </div>
      </section>
      <section className="mx-(--work-inset) border-t border-border pt-3">
        <header className="mb-2 flex min-h-11 items-center">
          <h2 data-work-section="" className="min-w-0 flex-1">
            {SPACE_SESSION_GROUP}
          </h2>
          <button
            type="button"
            className="grid size-11 place-items-center"
            aria-label={gt`Search`}
            onClick={explorer.search}
          >
            <SearchIcon size={20} />
          </button>
          {props.onAdd && (
            <button
              type="button"
              className="grid size-11 place-items-center"
              aria-label={gt`New thread`}
              onClick={props.onAdd}
            >
              <PlusIcon size={22} />
            </button>
          )}
          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  className="grid size-11 place-items-center"
                  aria-label={gt`More`}
                />
              }
            >
              <EllipsisIcon size={22} />
            </MenuTrigger>
            <MenuPopup side="bottom" align="end">
              <MenuItem onClick={() => explorer.select(null)}>{gt`Project overview`}</MenuItem>
              <MenuItem onClick={() => explorer.select("timeline")}>{gt`Work timeline`}</MenuItem>
              <MenuItem onClick={() => props.onResources("bot")}>{gt`Bots`}</MenuItem>
              <MenuItem onClick={explorer.graph}>{gt`Graph view`}</MenuItem>
              <MenuItem onClick={props.onRefresh}>{gt`Refresh`}</MenuItem>
            </MenuPopup>
          </Menu>
        </header>
        <div className="grid grid-cols-1 gap-2">
          {ordered.map((node) => {
            const children = snapshot.children
              .get(node.id)
              ?.filter((child) => !child.archivedSession);
            return (
              <div key={node.id} className="min-w-0">
                {row(node, false)}
                {!!children?.length && (
                  <div className="ms-5 mt-1 grid grid-cols-1 gap-1 border-s border-border ps-3">
                    {children.map((child) => row(child, true))}
                  </div>
                )}
              </div>
            );
          })}
          {!roots.length && (
            <p role="status" className="py-6 text-center text-sm text-muted-foreground">
              {busy ? gt`Loading…` : gt`No threads yet`}
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
