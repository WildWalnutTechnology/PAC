import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ModelSelection, ThreadId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { sidebarProviderEntriesAtom } from "~/components/Sidebar";
import type { SidebarProviderEntry } from "~/components/sidebar/SidebarThreadRow";
import { useLocation, useRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, type ReactNode } from "react";
import { useComposerDraftStore, DraftId } from "~/composerDraftStore";
import { PanelTabCloseButton } from "~/components/ui/panel-tab-close-button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { useQuietThreadShells, useServerConfigs } from "~/state/entities";
import { pacPageOfPath } from "../pages.logic";
import { usePacWorkspaceSidebarStore } from "./workspaceSidebarStore";
import {
  resolvePacThreadStatus,
  resolvePacThreadModelKind,
  type PacModelKind,
  type PacThreadStatus,
} from "./workspaceSidebar.logic";
import { PacModelIconStack } from "./PacSidebarVisuals";
import { PacStatusDot } from "./PacStatusDot";

const TabKeys = Schema.Array(Schema.String);
type Tab = {
  key: string;
  title: string;
  modelKind?: PacModelKind;
  provider?: SidebarProviderEntry | undefined;
  status?: PacThreadStatus;
  open: () => void;
};

interface TitleProps {
  project: EnvironmentProject | null;
  threadId: ThreadId;
  title: string;
  model: ModelSelection | undefined;
  children: ReactNode;
}

export function WorkChatTabs(props: TitleProps) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const page = pacPageOfPath(pathname);
  const target = useThreadRouteTarget();
  const configs = useServerConfigs();
  const { project } = props;
  if (
    !project ||
    !target ||
    page ||
    isScratchProject(project, configs.get(project.environmentId)?.scratchWorkspaceRoot) ||
    (target.kind === "server" &&
      (target.threadRef.threadId !== props.threadId ||
        target.threadRef.environmentId !== project.environmentId))
  ) {
    return props.children;
  }
  return <ProjectTabs {...props} project={project} />;
}

function ProjectTabs({
  project,
  threadId,
  model,
  title,
  children,
}: TitleProps & { project: EnvironmentProject }) {
  const gt = useGT();
  const router = useRouter();
  const create = useNewThreadHandler();
  const { environmentId, id: projectId } = project;
  const userKey = usePacWorkspaceSidebarStore((state) => state.userKey);
  const threads = useQuietThreadShells();
  const providers = useAtomValue(sidebarProviderEntriesAtom).get(environmentId);
  const getComposerDraft = useComposerDraftStore((store) => store.getComposerDraft);
  const drafts = useComposerDraftStore((store) => store.draftThreadsByThreadKey);
  const storageKey = "pac:work-tabs:" + JSON.stringify([userKey, environmentId, projectId]);
  const [saved, save] = useLocalStorage(storageKey, [], TabKeys);
  // A draft and the resulting server thread share their thread ID.
  const active = "t:" + threadId;
  const remember = useEffectEvent((key: string, tab: string) => {
    if (key === storageKey && !saved.includes(tab))
      save((prev) => (prev.includes(tab) ? prev : [...prev, tab]));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persist a visit only on navigation, never re-open a tab while its close action navigates away.
  useEffect(() => {
    remember(storageKey, active);
  }, [storageKey, active]);

  const keys = new Set([...saved, active]);
  const items = new Map<string, Tab>();
  for (const thread of threads) {
    const key = "t:" + thread.id;
    if (
      thread.environmentId !== environmentId ||
      thread.projectId !== projectId ||
      !keys.has(key) ||
      thread.archivedAt ||
      thread.lineage?.sideChat
    )
      continue;
    items.set(key, {
      key,
      title: thread.title,
      modelKind: resolvePacThreadModelKind(thread),
      provider: providers?.get(thread.modelSelection.instanceId),
      status: resolvePacThreadStatus(thread),
      open: () => {
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: thread.id },
        });
      },
    });
  }
  for (const [id, draft] of Object.entries(drafts)) {
    const key = "t:" + draft.threadId;
    if (
      draft.environmentId !== environmentId ||
      draft.projectId !== projectId ||
      !keys.has(key) ||
      items.has(key) ||
      draft.promotedTo
    )
      continue;
    const composer = getComposerDraft(DraftId.make(id));
    items.set(key, {
      key,
      provider: composer?.activeProvider ? providers?.get(composer.activeProvider) : undefined,
      modelKind: resolvePacThreadModelKind({
        modelSelection: composer?.activeProvider
          ? composer.modelSelectionByProvider[composer.activeProvider]
          : undefined,
      }),
      title: gt`New conversation`,
      open: () => {
        void router.navigate({ to: "/draft/$draftId", params: { draftId: DraftId.make(id) } });
      },
    });
  }
  // Cold and newly promoted threads may be active before the sidebar lists them.
  if (!items.has(active)) items.set(active, { key: active, title, open: () => {} });
  const current = items.get(active);
  if (current && model) {
    current.modelKind = resolvePacThreadModelKind({ modelSelection: model });
    current.provider = providers?.get(model.instanceId);
  }
  const tabs = Array.from(keys).flatMap((key) => items.get(key) ?? []);
  return (
    <WorkTabStrip
      tabs={tabs}
      active={active}
      onClose={(key) => save((prev) => prev.filter((item) => item !== key))}
      onCreate={() => {
        void create(scopeProjectRef(environmentId, projectId));
      }}
    >
      {children}
    </WorkTabStrip>
  );
}

export function WorkTabStrip(props: {
  tabs: readonly Tab[];
  active: string;
  children: ReactNode;
  onCreate: () => void;
  onClose: (key: string) => void;
}) {
  const gt = useGT();
  const scroller = useRef<HTMLDivElement>(null);
  const single = props.tabs.length === 1;
  const activeIndex = props.tabs.findIndex((tab) => tab.key === props.active);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep selection in view after navigation, closing or resizing the sidebar.
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const reveal = () => {
      const current = box.children[activeIndex];
      if (!(current instanceof HTMLElement)) return;
      const left = current.offsetLeft;
      const right = left + current.offsetWidth;
      if (left < box.scrollLeft) box.scrollLeft = left;
      else if (right > box.scrollLeft + box.clientWidth) box.scrollLeft = right - box.clientWidth;
    };
    reveal();
    return observeResize([box, ...Array.from(box.children)], reveal);
  }, [activeIndex]);
  return (
    <div
      data-pac-work-tabs=""
      className="group/worktabs @container/worktabs flex min-w-0 flex-1 items-center gap-1"
    >
      <div
        ref={scroller}
        className="relative flex min-w-0 items-center gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [-webkit-app-region:no-drag]"
        onWheel={(event) => {
          const box = event.currentTarget;
          if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && box.scrollWidth > box.clientWidth)
            box.scrollLeft += event.deltaY;
        }}
      >
        {props.tabs.map((tab, index) => {
          const active = tab.key === props.active;
          const closeable = !single;
          return (
            <div
              key={tab.key}
              data-active-tab={active ? "" : undefined}
              data-pac-work-tab={tab.key}
              onContextMenu={(event) => {
                if (!active) event.stopPropagation();
              }}
              className={cn(
                "group/tab relative isolate flex min-w-0 items-center gap-1 rounded-md",
                !single &&
                  "h-8 max-w-[min(10.5rem,calc(100cqi-2rem))] shrink-0 pl-2 pr-2.5 text-sm/5 sm:h-7 [&_[data-thread-title-chevron]]:hidden [&_li]:font-normal",
                !single &&
                  (active
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"),
              )}
            >
              {closeable ? (
                <PanelTabCloseButton
                  label={gt`Close tab` + " · " + tab.title}
                  onClick={() => {
                    if (active) (props.tabs[index + 1] ?? props.tabs[index - 1])?.open();
                    props.onClose(tab.key);
                  }}
                >
                  <PacModelIconStack
                    kinds={[tab.modelKind ?? "generic"]}
                    providerEntries={tab.provider ? [tab.provider] : undefined}
                    size={14}
                  />
                </PanelTabCloseButton>
              ) : null}
              {tab.status && tab.status !== "idle" && tab.status !== "done" && (
                <PacStatusDot status={tab.status} />
              )}
              {active ? (
                props.children
              ) : (
                <SharedTooltipTrigger
                  label={tab.title}
                  render={
                    <button
                      type="button"
                      aria-current={active ? "page" : undefined}
                      className="flex h-full min-w-0 cursor-pointer items-center gap-1 rounded-md text-sm outline-none before:absolute before:inset-0 before:-z-10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
                      onClick={() => {
                        if (!active) tab.open();
                      }}
                    />
                  }
                >
                  <span className="truncate">{tab.title}</span>
                </SharedTooltipTrigger>
              )}
            </div>
          );
        })}
      </div>
      <SharedTooltipTrigger
        label={gt`New conversation`}
        render={
          <button
            type="button"
            aria-label={gt`New conversation`}
            onClick={props.onCreate}
            className={cn(
              "grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-foreground/5 hover:text-foreground focus-visible:opacity-100 [-webkit-app-region:no-drag]",
              single && "pointer-fine:opacity-0 group-hover/worktabs:opacity-100",
            )}
          />
        }
      >
        <PlusIcon size={15} aria-hidden />
      </SharedTooltipTrigger>
    </div>
  );
}
