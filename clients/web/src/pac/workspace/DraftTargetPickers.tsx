import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ScopedProjectRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon, FolderIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import type { EnvironmentOption } from "~/components/BranchToolbar.logic";
import { ComposerControl } from "~/components/chat/ComposerControl";
import { useComposerMenuProps } from "~/components/chat/composerEventScope";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import type { DraftId } from "~/composerDraftStore";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useScratchProject } from "~/hooks/useScratchProject";
import { m } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { moveDraftToProject } from "~/lib/moveDraftToProject";
import { useProjects } from "~/state/entities";

import { usePacNewProjectDialog } from "../newProjectDialog";
import { canTargetDraftWorkspace } from "./draftProject";
import { PacStatusDot } from "./ComputerBadge";
import { PlaceGlyph, usePlaceStatus } from "./NewProjectDialog";
import { groupPacProjectsByPlace, pacCurrentPlaceKey, pacProjectPlace } from "./placeProject.logic";
import type { PacLinkedPlace } from "./computerLink.logic";
import { usePacComputerLinks, usePacWorkPlaces } from "./useComputerLink";
import { usePacComputers } from "./useComputers";
import { useOpenPacDevice } from "./useOpenPacDevice";
import { pacDeviceHost, type PacWorkPlace } from "./workPlaces.logic";
import { isBotProject } from "../bots/botProjects.logic";
import { usePacCompact } from "../shell/pacPhone";
import { PhoneChatSheetHeading } from "../touch/PhoneChatSheets";

/**
 * The new-session composer's target as one control: first the computer (a cloud computer or one
 * of the account's devices), then a project on it, "No project" by default. The trigger names the project;
 * the popup lists the computers on the left and the projects of the one
 * pointed at on the right.
 */
export function PacDraftTargetPickers(props: {
  readonly draftId: DraftId | null;
  readonly activeProjectRef: ScopedProjectRef | null;
  readonly environmentId: EnvironmentId;
  /** Unused: the control always names its computer. Kept for the ChatView mount point. */
  readonly showComputer?: boolean;
  readonly availableEnvironments: readonly EnvironmentOption[];
  readonly onEnvironmentChange?: ((environmentId: EnvironmentId) => void) | undefined;
}) {
  const { draftId, activeProjectRef, environmentId } = props;
  const gt = useGT();
  const menuProps = useComposerMenuProps();
  const compact = usePacCompact();
  const [open, setOpen] = useState(false);
  const places = usePacWorkPlaces(open, environmentId);
  const links = usePacComputerLinks();
  const computers = usePacComputers();
  const projects = useProjects();
  const openNewProjectDialog = usePacNewProjectDialog((state) => state.open);
  const openProjectDraft = useNewThreadHandler();
  const { scratchWorkspaceRootFor, openScratchProject } = useScratchProject();
  const { deviceProject } = useOpenPacDevice();
  const [browsedKey, setBrowsedKey] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  // A pick can finish after a newer one started; only the newest may move the draft.
  const pendingRef = useRef<symbol | null>(null);

  const isScratch = (project: EnvironmentProject) =>
    isScratchProject(project, scratchWorkspaceRootFor(project.environmentId));
  const activeProject =
    activeProjectRef === null
      ? null
      : (projects.find(
          (project) =>
            project.environmentId === activeProjectRef.environmentId &&
            project.id === activeProjectRef.projectId,
        ) ?? null);
  const attachedProject =
    activeProject !== null &&
    !isScratch(activeProject) &&
    !pacProjectPlace(activeProject, links).isDeviceRoot
      ? activeProject
      : null;
  const currentKey = pacCurrentPlaceKey({ places, project: activeProject, environmentId, links });
  const currentPlace = places.find((place) => place.key === currentKey) ?? null;
  const shownKey = browsedKey ?? currentKey;
  const shownPlace = places.find((place) => place.key === shownKey) ?? null;
  const byPlace = groupPacProjectsByPlace(
    projects.filter(
      (project) => project.archivedAt == null && !isScratch(project) && !isBotProject(project),
    ),
    links,
  );
  const search = query.trim().toLowerCase();
  const shownProjects = (shownKey === null ? [] : (byPlace.get(shownKey) ?? [])).filter(
    (project) => search === "" || project.title.toLowerCase().includes(search),
  );
  // Before the computers have answered, the trigger still names the one the session runs on.
  const fallbackComputer = computers.find((computer) => computer.environmentId === environmentId);
  const placeName =
    currentPlace === null
      ? (fallbackComputer?.label ?? "")
      : currentPlace.kind === "computer"
        ? currentPlace.computer.label
        : currentPlace.device.name;
  const projectName =
    attachedProject?.title ??
    gt({ context: "new session target: not attached to any project" })`No project`;

  const close = () => {
    setOpen(false);
    setBrowsedKey(null);
    setQuery("");
  };

  // Retargeting an empty draft would overwrite the project's own draft, so open that one instead.
  const moveDraftTo = async (project: EnvironmentProject) => {
    if (!canTargetDraftWorkspace(project, { environmentId })) return;
    if (draftId === null || !moveDraftToProject(draftId, project)) {
      await openProjectDraft(scopeProjectRef(project.environmentId, project.id));
    }
  };

  const run = async (target: () => Promise<EnvironmentProject | null>) => {
    close();
    const request = Symbol("pick");
    pendingRef.current = request;
    setBusy(true);
    try {
      const project = await target();
      if (project !== null && pendingRef.current === request) await moveDraftTo(project);
    } catch (cause) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not switch where this session works`,
          description: thrownErrorMessage(cause, m) ?? gt`An error occurred.`,
        }),
      );
    }
    if (pendingRef.current === request) {
      pendingRef.current = null;
      setBusy(false);
    }
  };

  const pickNoProject = (place: PacWorkPlace) => {
    if (place.key === currentKey && attachedProject === null) return close();
    if (place.kind === "computer") {
      const target = place.computer.environmentId;
      if (activeProject === null && props.onEnvironmentChange) {
        close();
        props.onEnvironmentChange(target);
        return;
      }
      void run(() => openScratchProject(target));
      return;
    }
    const host = pacDeviceHost(place, null, environmentId);
    if (host === null) return close();
    void run(() => deviceProject(host.environmentId, place.device));
  };

  const pickProject = (project: EnvironmentProject) => {
    if (attachedProject?.id === project.id) return close();
    void run(async () => project);
  };

  const newProject = (place: PacWorkPlace) => {
    close();
    openNewProjectDialog(
      place.kind === "computer"
        ? { environmentId: place.computer.environmentId }
        : {
            environmentId: pacDeviceHost(place, null, environmentId)?.environmentId ?? null,
            deviceSlug: place.device.slug,
          },
    );
  };

  const shownName =
    shownPlace === null
      ? ""
      : shownPlace.kind === "computer"
        ? shownPlace.computer.label
        : shownPlace.device.name;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setOpen(true);
        else close();
      }}
    >
      <PopoverTrigger
        render={<ComposerControl size="sm" className="min-w-0 max-w-80 shrink" />}
        disabled={busy}
        aria-label={gt({
          context: "new session target: computer, then project",
        })`Work on ${{ computer: placeName }} · ${{ project: projectName }}`}
        data-pac-draft-target
        data-pac-work-place-picker
      >
        {attachedProject !== null ? (
          <ProjectFavicon project={attachedProject} className="size-3.5 shrink-0" />
        ) : (
          <FolderIcon className="size-3.5 shrink-0 opacity-70" />
        )}
        <span className="min-w-0 truncate" data-composer-control-label data-pac-project-label>
          {attachedProject?.title ?? gt`Select a project`}
        </span>
      </PopoverTrigger>
      <PopoverPopup
        align="start"
        side="top"
        padding="none"
        className="w-[34rem] max-w-[calc(100vw-2rem)]"
        data-pac-chat-sheet={compact ? "project" : undefined}
        touchBackdrop={compact}
        {...menuProps}
      >
        {compact && <PhoneChatSheetHeading title={gt`Select a project`} close={close} />}
        <div
          className="flex max-h-[min(24rem,var(--available-height,24rem))] min-h-0 flex-col sm:flex-row"
          data-pac-place-project-popup
        >
          <div className="flex max-h-44 min-w-0 shrink flex-col sm:max-h-none sm:shrink-0 border-border border-b sm:w-1/2 sm:border-e sm:border-b-0">
            <div className="px-3 pt-3 pb-1.5 font-medium text-muted-foreground text-xs">
              <T>1 · Computer</T>
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1.5 pb-1.5">
              {places.length === 0 ? (
                <div className="px-2 py-3 text-muted-foreground text-xs">
                  <T>Looking for your computers…</T>
                </div>
              ) : null}
              {places.map((place) => (
                <PlaceRow
                  key={place.key}
                  place={place}
                  shown={place.key === shownKey}
                  current={place.key === currentKey}
                  onShow={() => {
                    setBrowsedKey(place.key);
                    setQuery("");
                  }}
                />
              ))}
            </div>
          </div>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="flex items-center gap-1.5 px-3 pt-3 pb-1.5 font-medium text-muted-foreground text-xs">
              <span className="shrink-0">
                <T>2 · Project</T>
              </span>
              {shownPlace !== null ? (
                <span className="min-w-0 truncate font-normal">
                  {gt({
                    context: "header of the project list: projects on this computer",
                  })`on ${{ computer: shownName }}`}
                </span>
              ) : null}
            </div>
            {shownPlace === null ? null : !shownPlace.available ? (
              <div className="px-3 py-3 text-muted-foreground text-xs">
                <T>This computer cannot take work right now.</T>
              </div>
            ) : (
              <>
                {(byPlace.get(shownPlace.key)?.length ?? 0) > 6 ? (
                  <div className="px-3 pb-1.5">
                    <input
                      type="search"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      aria-label={gt`Search projects`}
                      placeholder={gt`Search projects...`}
                      className="h-9 w-full rounded-full border border-border bg-transparent px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                  </div>
                ) : null}
                <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1.5 pb-1.5">
                  <OptionRow
                    selected={shownKey === currentKey && attachedProject === null}
                    onClick={() => pickNoProject(shownPlace)}
                    mark="pac-no-project"
                    icon={<FolderIcon className="size-4 shrink-0" />}
                    title={
                      <>
                        {gt({
                          context: "new session target: not attached to any project",
                        })`No project`}
                        <span className="rounded-sm border border-border px-1 font-normal text-xs text-muted-foreground leading-4">
                          <T>Default</T>
                        </span>
                      </>
                    }
                    description={
                      shownPlace.kind === "device" ? (
                        <T>Works on this device directly. Attach a project any time.</T>
                      ) : (
                        <T>
                          Runs in a temporary folder on this computer. Attach a project any time.
                        </T>
                      )
                    }
                  />
                  {shownProjects.map((project) => (
                    <OptionRow
                      key={`${project.environmentId}:${project.id}`}
                      selected={
                        attachedProject !== null &&
                        attachedProject.environmentId === project.environmentId &&
                        attachedProject.id === project.id
                      }
                      disabled={
                        shownPlace.kind === "device" &&
                        !shownPlace.hosts.some(
                          (host) => host.environmentId === project.environmentId,
                        )
                      }
                      onClick={() => pickProject(project)}
                      mark="pac-project-option"
                      icon={<ProjectFavicon project={project} className="size-4 shrink-0" />}
                      title={<span className="min-w-0 truncate">{project.title}</span>}
                    />
                  ))}
                  {search !== "" && shownProjects.length === 0 ? (
                    <div className="px-2 py-2 text-muted-foreground text-xs">
                      <T>No matching projects.</T>
                    </div>
                  ) : null}
                  <div className="mt-1 border-border border-t pt-1">
                    <OptionRow
                      selected={false}
                      onClick={() => newProject(shownPlace)}
                      mark="pac-new-project"
                      icon={<PlusIcon className="size-4 shrink-0" />}
                      title={gt`New project…`}
                    />
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function PlaceRow(props: {
  readonly place: PacWorkPlace;
  readonly shown: boolean;
  readonly current: boolean;
  readonly onShow: () => void;
}) {
  const { place } = props;
  const status = usePlaceStatus(place);
  const name = place.kind === "computer" ? place.computer.label : place.device.name;
  return (
    <button
      type="button"
      aria-pressed={props.shown}
      aria-label={name}
      data-pac-place={place.key}
      onClick={props.onShow}
      onMouseEnter={place.available ? props.onShow : undefined}
      className={cn(
        "flex min-h-11 min-w-0 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        props.shown ? "bg-sidebar-row-active text-sidebar-foreground" : "hover:bg-accent/50",
        !place.available && "text-muted-foreground",
      )}
    >
      <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-background text-foreground">
        <PlaceGlyph place={place} className="size-3.5" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5 text-sm">
          <span className="min-w-0 wrap-anywhere">{name}</span>
        </span>
        <span className="flex min-w-0 items-center gap-1 text-muted-foreground text-xs">
          <PacStatusDot status={status.dot} />
          <span className="min-w-0 wrap-anywhere">{status.line}</span>
        </span>
      </span>
      {props.current ? (
        <CheckIcon className="size-3.5 shrink-0" />
      ) : (
        <ChevronRightIcon className="size-3.5 shrink-0 opacity-40" />
      )}
    </button>
  );
}

function OptionRow(props: {
  readonly disabled?: boolean;
  readonly selected: boolean;
  readonly onClick: () => void;
  readonly icon: ReactNode;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  /** Marks the row for tests, as `data-<name>`. */
  readonly mark: string;
}) {
  const { selected, onClick, icon, title, description } = props;
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={props.disabled}
      onClick={onClick}
      {...{ [`data-${props.mark}`]: true }}
      className={cn(
        "flex min-h-11 min-w-0 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        selected && "bg-sidebar-row-active text-sidebar-foreground",
        props.disabled && "cursor-default opacity-50",
      )}
    >
      {icon}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5 text-sm">{title}</span>
        {description ? (
          <span className="text-muted-foreground text-xs leading-snug">{description}</span>
        ) : null}
      </span>
      {selected ? <CheckIcon className="size-3.5 shrink-0" /> : null}
    </button>
  );
}

/** Display the project device in the toolbar; environment IDs still address the Agent host. */
export function resolvePacProjectToolbar(
  environmentId: EnvironmentId | undefined,
  place: PacLinkedPlace | null,
  environments: readonly EnvironmentOption[],
) {
  return {
    isOnDevice: place !== null,
    environments:
      place === null
        ? environments
        : environments.map((option) =>
            option.environmentId === environmentId
              ? { ...option, label: place.device.name, machine: "desktop" as const }
              : option,
          ),
  };
}
