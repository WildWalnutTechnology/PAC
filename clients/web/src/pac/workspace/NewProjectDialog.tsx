import { trackScopedSubmission } from "../submissionAnalytics";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  findExistingAddProject,
  getCloneDestinationPath,
} from "@t3tools/client-runtime/operations/projects";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import {
  COMPUTER_LINK,
  type PacLinkedProject,
  type PacWorkspaceSource,
} from "@t3tools/pac-contracts";
import { part, plural, T, useGT, Var } from "gt-react";
import {
  ChevronDownIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  GitBranchIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { filesystemEnvironment } from "~/state/filesystem";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { WorkspaceSteps, type WorkspaceStep, type WorkspacePickerFocus } from "./WorkspaceSteps";
import { WorkspaceSourcePicker } from "./WorkspaceSources";
import { useWorkspaceSetup } from "./useWorkspaceSetup";

import { suggestAppAccessForRemote } from "~/components/sourceControlAppAccessToast";
import { Button } from "~/components/ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "~/components/ui/menu";
import { MiddleTruncate } from "~/components/ui/middle-truncate";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useNewProject } from "~/hooks/useNewProject";
import { m } from "~/i18n/messages";
import { cn, newProjectId } from "~/lib/utils";
import { useProjects, waitForProject } from "~/state/entities";
import { useEnvironment } from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { readEnvironmentScope } from "~/state/session";
import { sourceControlEnvironment } from "~/state/sourceControl";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";

import { FileFolderIcon } from "../files/FileFolderIcon";
import { usePacCompact } from "../shell/pacPhone";
import "../touch/phoneWork.css";
import { usePacNewProjectDialog } from "../newProjectDialog";
import { usePacApiFor, usePacEnteredComputer } from "../usePacApi";
import { PacStatusDot } from "./ComputerBadge";
import { pacLinkPath, pacLinkProjectName } from "./computerLink.logic";
import { pacPlatformLabel, type PacComputer } from "./computers.logic";
import { PacMacFolderBrowser, type MacFolderBrowserTarget } from "./MacFolderBrowser";
import { FolderSelectionPanel } from "./FolderPicker";
import { resolveNativeLocalFolderPicker } from "./folderPicker.logic";
import { leafFolderName } from "./macFolderBrowser.logic";
import {
  validWorkspaceFolderName,
  pacDestinationPreview,
  resolvePacNewProjectPlan,
  type PacNewProjectForm,
  type PacNewProjectMode,
  type PacNewProjectPlan,
} from "./newProjectDialog.logic";
import { PacPlaceIcon } from "./PlaceIcon";
import { reloadPacComputerLink, usePacWorkPlaces } from "./useComputerLink";
import {
  defaultPacWorkPlaceKey,
  isLocalPacWorkPlace,
  pacDeviceHost,
  type PacWorkPlace,
} from "./workPlaces.logic";

/** The clone request is stamped when it is sent, outside render. */
const nowIso = () => new Date().toISOString();

/** Mounted once at the app root; `usePacNewProjectDialog().open()` shows it. */
export function PacNewProjectDialogHost() {
  const isOpen = usePacNewProjectDialog((state) => state.isOpen);
  const environmentId = usePacNewProjectDialog((state) => state.environmentId);
  const deviceSlug = usePacNewProjectDialog((state) => state.deviceSlug);
  return isOpen ? (
    <PacNewProjectDialog preferredEnvironmentId={environmentId} preferredDeviceSlug={deviceSlug} />
  ) : null;
}

function PacNewProjectDialog(props: {
  readonly preferredEnvironmentId: EnvironmentId | null;
  readonly preferredDeviceSlug: string | null;
}) {
  const gt = useGT();
  const workspace = usePacNewProjectDialog((state) => state.workspace);
  const phone = usePacCompact() && !workspace;
  const close = usePacNewProjectDialog((state) => state.close);
  const entered = usePacEnteredComputer().computer;
  const preferredEnvironmentId = entered?.environmentId ?? props.preferredEnvironmentId;
  const onWorkspaceCreated = usePacNewProjectDialog((state) => state.onWorkspaceCreated);
  const onWorkProject = usePacNewProjectDialog((state) => state.onWorkProject);
  const onSpaceProject = usePacNewProjectDialog((state) => state.onSpaceProject);
  const onProject = onWorkProject ?? onSpaceProject;
  const isCurrent = () => {
    const state = usePacNewProjectDialog.getState();
    return (
      state.isOpen &&
      state.workspace === workspace &&
      state.onWorkspaceCreated === onWorkspaceCreated &&
      (state.onWorkProject ?? state.onSpaceProject) === onProject
    );
  };
  const allPlaces = usePacWorkPlaces(true, entered?.environmentId ?? null);
  const places = onWorkProject
    ? allPlaces.filter(
        (entry) =>
          entry.kind === "computer" && entry.computer.environmentId === preferredEnvironmentId,
      )
    : allPlaces;
  const projects = useProjects();
  const handleNewThread = useNewThreadHandler();
  const createEmptyProject = useNewProject();
  const startProjectClone = useAtomCommand(sourceControlEnvironment.startProjectClone, {
    reportFailure: false,
  });
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    reportFailure: false,
  });

  const [sources, setSources] = useState<PacWorkspaceSource[]>([]);
  const [selecting, setSelecting] = useState(false);
  const [pickerFocus, setPickerFocus] = useState<WorkspacePickerFocus>(null);
  const [step, setStep] = useState<WorkspaceStep>(0);
  const [lead, setLead] = useState(false);
  const [goal, setGoal] = useState("");
  const [customName, setCustomName] = useState<string>();
  const [folderName, setFolderName] = useState("");
  const metadata = useAtomQueryRunner(filesystemEnvironment.getMetadata, {
    refresh: true,
    reportFailure: false,
  });
  const [pickedPlaceKey, setPickedPlaceKey] = useState<string | null>(null);
  const [pickedHostId, setPickedHostId] = useState<EnvironmentId | null>(null);
  const [source, setSource] = useState<PacNewProjectMode | "new">(
    () =>
      usePacNewProjectDialog.getState().initialMode ?? (onProject || workspace ? "empty" : "clone"),
  );
  const [repository, setRepository] = useState("");
  const [destinationDirectory, setDestinationDirectory] = useState<string | null>(null);
  const [folderPath, setFolderPath] = useState("");
  const [name, setName] = useState("");
  const [browsing, setBrowsing] = useState<"folder" | "destination" | null>(null);
  const [pickingNative, setPickingNative] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const defaultHost = workspace
    ? places.find((item) => item.kind === "computer" && item.available)
    : undefined;
  const placeKey = defaultPacWorkPlaceKey(places, pickedPlaceKey, {
    environmentId:
      preferredEnvironmentId ??
      (defaultHost?.kind === "computer" ? defaultHost.computer.environmentId : null),
    deviceSlug: props.preferredDeviceSlug,
  });
  const place = places.find((entry) => entry.key === placeKey) ?? null;
  const device = place?.kind === "device" ? place.device : null;
  // Sessions run on a cloud computer: the place itself, or the one whose Agent reaches the device.
  const computer = !place?.available
    ? null
    : place.kind === "computer"
      ? place.computer
      : workspace && pickedHostId
        ? (place.hosts.find((host) => host.environmentId === pickedHostId) ?? null)
        : pacDeviceHost(place, pickedHostId, preferredEnvironmentId);
  const computerId = computer?.environmentId ?? null;
  const environment = useEnvironment(computerId);
  const api = usePacApiFor(computerId);
  const cloudName = computer?.label ?? "";
  const placeName = device?.name ?? cloudName;
  // A linked device requires a folder. Keep the computer's choice for the return trip.
  const activeSource = device && workspace ? "folder" : source;
  const newFolder = activeSource === "new";
  const mode = activeSource === "new" ? "empty" : activeSource;
  const form: PacNewProjectForm = {
    mode,
    computer,
    device,
    repository,
    destinationDirectory,
    folderPath,
    name,
    baseDirectory: environment?.serverConfig?.settings.addProjectBaseDirectory,
    ghqCloneLayout: environment?.serverConfig?.settings.ghqCloneLayout === true,
    newProjectsRoot: environment?.serverConfig?.newProjectsRoot,
  };
  const plan = resolvePacNewProjectPlan(form);
  const suggested = newFolder
    ? folderName.trim()
    : plan.ok
      ? plan.name
      : mode === "empty" && sources.length === 1
        ? leafFolderName(sources[0]!.path)
        : "";
  const title = (customName ?? suggested).trim();
  const duplicateName =
    workspace &&
    step === 2 &&
    !!title &&
    projects.some(
      (project) =>
        project.environmentId === computerId &&
        project.archivedAt == null &&
        project.title === title,
    );
  const folderValid = validWorkspaceFolderName(folderName);
  const folderDestination =
    destinationDirectory && folderValid
      ? getCloneDestinationPath(destinationDirectory, folderName.trim())
      : "";
  const sourceReady =
    !!computer &&
    (device || mode !== "empty"
      ? plan.ok
      : newFolder
        ? !!folderDestination
        : onSpaceProject !== null || !!form.newProjectsRoot);
  const setup = useWorkspaceSetup({
    environmentId: workspace ? computerId : null,
    sources,
    onWorkspaceCreated,
    onSpaceProject,
    lead,
    goal: goal.trim(),
    close,
    isCurrent,
    setError,
    setSubmitting,
    handleNewThread,
  });
  const destination = pacDestinationPreview(form);
  const onlineCount = places.filter((entry) => entry.available).length;
  const isLocal = isLocalPacWorkPlace(place);
  const nativePicker = place
    ? resolveNativeLocalFolderPicker(
        place.kind,
        isLocal,
        typeof window === "undefined" ? undefined : window.desktopBridge,
      )
    : null;
  const usesNativePicker = nativePicker !== null;
  const isFolderMode = device !== null || mode === "folder";

  const pickPlace = (key: string) => {
    if (workspace && key === placeKey) return;
    setPickedPlaceKey(key);
    setPickerFocus(null);
    setPickedHostId(null);
    // Paths belong to one computer's filesystem.
    setDestinationDirectory(null);
    setFolderPath("");
    setBrowsing(null);
    setError(null);
  };

  const applyPickedFolder = (path: string, target: "folder" | "destination") => {
    if (target === "destination") {
      setDestinationDirectory(path);
      return;
    }
    if (workspace && !device) setSource("folder");
    setFolderPath(path);
  };

  const openFolderPicker = async (
    target: "folder" | "destination" = isFolderMode ? "folder" : "destination",
  ) => {
    if (computer === null || pickingNative) return;
    setError(null);
    if (nativePicker) {
      setPickingNative(true);
      const initialPath =
        target === "folder"
          ? folderPath || form.baseDirectory || null
          : destinationDirectory || form.baseDirectory || null;
      try {
        const picked = await nativePicker(initialPath);
        if (isCurrent() && picked && picked.trim() !== "") {
          applyPickedFolder(picked, target);
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : gt`Could not open the folder picker.`);
      }
      setPickingNative(false);
      return;
    }
    setBrowsing(target);
  };

  const openProject = async (
    environmentId: EnvironmentId,
    projectId: ProjectId,
    waitMs?: number,
  ) => {
    const projectRef = scopeProjectRef(environmentId, projectId);
    const project = await waitForProject(projectRef, waitMs).catch(() => null);
    if (onProject) {
      if (!isCurrent()) return false;
      if (!project) {
        setError(workspace ? gt`Failed to open workspace` : gt`Failed to open project`);
        return false;
      }
      try {
        await onProject(project);
        return true;
      } catch (cause) {
        setError(thrownErrorMessage(cause, m) ?? gt`An error occurred.`);
        return false;
      }
    }
    await handleNewThread(projectRef).catch((cause: unknown) => {
      setError(thrownErrorMessage(cause, m) ?? gt`An error occurred.`);
    });
    return true;
  };

  const run = async (ready: Extract<PacNewProjectPlan, { ok: true }>): Promise<boolean> => {
    if (!readEnvironmentScope(ready.environmentId, AuthOrchestrationOperateScope)) {
      setError(
        workspace
          ? gt`This connection cannot add workspaces.`
          : gt`This connection cannot add projects.`,
      );
      return false;
    }
    if (ready.kind === "empty" && (!workspace || (onSpaceProject && !newFolder))) {
      // Keep Space's project initialization. Retry incomplete setup against the same project.
      let finished = true;
      const created = await createEmptyProject(
        {
          environmentId: ready.environmentId,
          name: ready.name,
          publishTo: null,
        },
        async (projectRef, project) => {
          if (onSpaceProject && (lead || sources.length)) {
            finished = false;
            try {
              finished = await setup.finish(projectRef, false);
            } catch (cause) {
              setError(thrownErrorMessage(cause, m) ?? gt`An error occurred.`);
            }
            return;
          }
          if (onProject) {
            if (isCurrent()) {
              await onProject(project);
            }
            return;
          }
          await onWorkspaceCreated?.(project);
          await handleNewThread(projectRef);
        },
      );
      return created && finished;
    }
    if (ready.kind !== "clone") {
      const projectId = newProjectId();
      let folder: { readonly path: string; readonly name: string };
      if (ready.kind === "empty") {
        if (newFolder) {
          if (!folderDestination) return false;
          const result = await metadata({
            environmentId: ready.environmentId,
            input: { paths: [folderDestination] },
          });
          if (result._tag === "Failure") throw squashAtomCommandFailure(result);
          if (result.value.entries[0] !== null)
            throw new Error(gt`This name is in use. Choose another folder name.`);
          folder = { path: folderDestination, name: title };
        } else {
          if (!form.newProjectsRoot) return false;
          folder = {
            path: getCloneDestinationPath(form.newProjectsRoot, "pac-" + projectId),
            name: title,
          };
        }
      } else if (ready.kind === "folder") {
        folder = ready;
      } else {
        if (api === null) {
          setError(
            workspace
              ? gt`This connection cannot add workspaces.`
              : gt`This connection cannot add projects.`,
          );
          return false;
        }
        // The cloud computer keeps a link folder for the device's project; the project lives there.
        try {
          const linked = await api.post<PacLinkedProject>(
            pacLinkPath(COMPUTER_LINK.projects, { slug: ready.slug }),
            { remotePath: ready.remotePath, name: ready.name },
          );
          folder = { path: linked.folder, name: linked.name };
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : gt`An error occurred.`);
          return false;
        }
        reloadPacComputerLink(ready.environmentId, { refresh: true });
      }
      const existing = findExistingAddProject({
        projects,
        environmentId: ready.environmentId,
        path: folder.path,
      });
      if (existing) {
        if (workspace)
          throw new Error(
            gt`This folder already belongs to a workspace. Choose a different folder.`,
          );
        if (existing.archivedAt != null) {
          void updateProject({
            environmentId: existing.environmentId,
            input: { projectId: existing.id, archived: false },
          });
        }
        return openProject(existing.environmentId, existing.id);
      }
      const created = await createProject({
        environmentId: ready.environmentId,
        input: {
          projectId,
          title: workspace ? title : folder.name,
          workspaceRoot: folder.path,
          createWorkspaceRootIfMissing: !workspace || ready.kind === "empty",
          defaultModelSelection: null,
        },
      });
      if (created._tag === "Failure") {
        if (!isAtomCommandInterrupted(created)) {
          setError(
            thrownErrorMessage(squashAtomCommandFailure(created), m) ?? gt`An error occurred.`,
          );
        }
        return false;
      }
      if (workspace) return setup.finish(scopeProjectRef(ready.environmentId, projectId), false);
      return openProject(ready.environmentId, projectId);
    }
    const started = await startProjectClone({
      environmentId: ready.environmentId,
      input: {
        projectId: newProjectId(),
        title: workspace ? title : ready.name,
        createdAt: nowIso(),
        remoteUrl: ready.remoteUrl,
        destinationPath: ready.destinationPath,
      },
    });
    if (started._tag === "Failure") {
      if (!isAtomCommandInterrupted(started)) {
        setError(
          thrownErrorMessage(squashAtomCommandFailure(started), m) ?? gt`An error occurred.`,
        );
      }
      return false;
    }
    void suggestAppAccessForRemote(ready.environmentId, ready.remoteUrl);
    // The workspace setup waits for the clone if it needs a usable directory.
    if (workspace)
      return setup.finish(scopeProjectRef(ready.environmentId, started.value.projectId), true);
    return openProject(ready.environmentId, started.value.projectId, 3_000);
  };

  const submit = async () => {
    if (submitting || pickingNative) return;
    setError(null);
    if (workspace && setup.pending) return setup.retry();
    if (workspace && step < 2) {
      if (step === 1) {
        if (!sourceReady) return;
        setPickedPlaceKey(placeKey);
        setPickedHostId(computerId);
      }
      setStep(step === 0 ? 1 : 2);
      return;
    }
    const ready =
      workspace && mode === "empty" ? resolvePacNewProjectPlan({ ...form, name: title }) : plan;
    if (
      !ready.ok ||
      (workspace && (!sourceReady || !title || duplicateName || (lead && title.length > 80)))
    )
      return;
    setSubmitting(true);
    const submitProject = async () => {
      const operation = workspace
        ? "workspace_create"
        : ready.kind === "clone"
          ? "project_clone_request"
          : ready.kind === "folder"
            ? "project_open"
            : ready.kind === "device"
              ? "project_link_device"
              : "project_create";
      const done = await trackScopedSubmission(
        ready.environmentId,
        operation,
        () => run(ready),
        Boolean,
      );
      if (done && isCurrent()) close();
    };
    await submitProject()
      .catch((cause: unknown) => {
        setError(thrownErrorMessage(cause, m) ?? gt`An error occurred.`);
      })
      .finally(() => setSubmitting(false));
  };

  const browserTarget: MacFolderBrowserTarget | null =
    device !== null && api !== null
      ? {
          kind: "device",
          api,
          slug: device.slug,
          label: device.name,
          os: device.os,
          projects: device.projects,
        }
      : computer !== null && device === null
        ? {
            kind: "computer",
            environmentId: computer.environmentId,
            label: computer.label,
            os: computer.os ?? computer.platform,
            baseDirectory: form.baseDirectory ?? null,
          }
        : null;

  const browserInitialPath =
    device !== null
      ? folderPath || "~"
      : browsing === "folder"
        ? folderPath || form.baseDirectory || "~"
        : destinationDirectory || form.baseDirectory || "~";

  const pickedFolderTitle = folderPath.trim() !== "" ? pacLinkProjectName(folderPath) : "";

  const placeRows =
    places.length === 0 ? (
      <p className="rounded-xl border border-dashed border-border px-3 py-4 text-xs text-muted-foreground">
        {workspace ? (
          gt`No computer is connected yet. Connect one first, then create the workspace.`
        ) : (
          <T>No computer is connected yet. Connect one first, then create the project.</T>
        )}
      </p>
    ) : workspace ? (
      <Menu>
        <MenuTrigger
          render={
            <button
              type="button"
              className="-mr-2 inline-flex min-h-8 min-w-0 max-w-[62%] items-center gap-1.5 rounded-lg px-2 text-xs text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground data-popup-open:bg-foreground/5 pointer-coarse:min-h-11"
            />
          }
        >
          {place ? (
            <>
              <PlaceGlyph place={place} className="size-4 shrink-0" badge={false} />
              <span className="truncate">
                {place.kind === "computer" ? place.computer.label : place.device.name}
              </span>
            </>
          ) : (
            <span className="truncate">{gt`Where to work`}</span>
          )}
          <ChevronDownIcon aria-hidden size={14} className="shrink-0" />
        </MenuTrigger>
        <MenuPopup align="end" className="w-72">
          <MenuRadioGroup value={placeKey ?? ""} onValueChange={pickPlace}>
            {places.map((entry) => (
              <MenuRadioItem
                key={entry.key}
                closeOnClick
                value={entry.key}
                aria-label={entry.kind === "computer" ? entry.computer.label : entry.device.name}
                disabled={!entry.available}
              >
                <span className="flex min-w-0 items-center gap-3 py-1">
                  <PlaceDetails place={entry} selected={entry.key === placeKey} />
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
    ) : (
      <RadioGroup
        value={placeKey ?? ""}
        onValueChange={(value: string) => pickPlace(value)}
        aria-label={gt`Where to work`}
        className="flex flex-col gap-1"
      >
        {places.map((entry) => (
          <PlaceSidebarRow key={entry.key} place={entry} selected={entry.key === placeKey} />
        ))}
      </RadioGroup>
    );
  const hostPicker =
    place?.kind === "device" && computer !== null ? (
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-2",
          !workspace && "rounded-xl border border-border/80 bg-muted/35 px-3.5 py-2.5",
        )}
      >
        <p data-pac-agent-computer-note className="text-xs text-muted-foreground">
          <T>
            The Agent runs on <Var>{cloudName}</Var>, where it uses its tools and skills.
          </T>
        </p>
        {place.hosts.length > 1 ? (
          <ToggleGroup
            size="xs"
            aria-label={gt`Cloud computer that does the work`}
            value={[computer.environmentId]}
            onValueChange={(value) => {
              const next = value[0] as EnvironmentId | undefined;
              if (!next) return;
              setPickedHostId(next);
              setFolderPath("");
              setBrowsing(null);
            }}
          >
            {place.hosts.map((host) => (
              <ToggleGroupItem key={host.environmentId} value={host.environmentId}>
                <PacPlaceIcon kind="cloud" os={host.os} className="size-3" />
                {host.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        ) : null}
      </div>
    ) : null;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting && !pickingNative) {
          if (selecting) setSelecting(false);
          else if (browsing) setBrowsing(null);
          else close();
        }
      }}
    >
      <DialogPopup
        data-pac-task-dialog={phone ? undefined : ""}
        variant={phone ? "fullscreen" : "default"}
        data-phone-create={phone ? "" : undefined}
        showCloseButton={false}
        className="overflow-hidden h-[min(37rem,100dvh)] sm:h-[min(37rem,100dvh-3rem)] sm:max-w-[760px]"
        data-pac-new-project-dialog
      >
        {selecting ? (
          <WorkspaceSourcePicker
            environmentId={computerId}
            initialDeviceId={device?.id}
            places={entered ? undefined : allPlaces}
            items={sources}
            cancel={() => setSelecting(false)}
            confirm={(items) => {
              setSources(items);
              setSelecting(false);
            }}
          />
        ) : browsing && browserTarget !== null ? (
          <div className="flex h-full min-h-0 flex-1 flex-col">
            <DialogTitle className="sr-only">
              <T>Choose a folder</T>
            </DialogTitle>
            <DialogDescription className="sr-only">
              <T>Browse folders on the selected computer.</T>
            </DialogDescription>
            <PacMacFolderBrowser
              key={
                browserTarget.kind === "device"
                  ? `device:${browserTarget.slug}`
                  : `computer:${browserTarget.environmentId}`
              }
              target={browserTarget}
              initialPath={browserInitialPath}
              onCancel={() => setBrowsing(null)}
              onPick={(picked) => {
                applyPickedFolder(picked, browsing);
                setBrowsing(null);
              }}
            />
          </div>
        ) : workspace ? (
          <WorkspaceSteps
            space={onSpaceProject !== null}
            items={sources}
            changeItems={setSources}
            pickerFocus={pickerFocus}
            selectItems={() => {
              setPickerFocus("files");
              setPickedPlaceKey(placeKey);
              setSelecting(true);
            }}
            step={step}
            goTo={(value) => {
              setPickerFocus(null);
              setError(null);
              setStep(value);
            }}
            lead={lead}
            setLead={setLead}
            goal={goal}
            setGoal={setGoal}
            name={customName ?? suggested}
            duplicateName={duplicateName && !setup.pending}
            setName={setCustomName}
            onlineCount={onlineCount}
            placeRows={placeRows}
            hostPicker={hostPicker}
            device={device !== null}
            computer={cloudName}
            place={placeName}
            source={activeSource}
            setSource={(next) => {
              setPickerFocus(next === "folder" ? "source" : null);
              // Keep the previous source until the picker returns a folder.
              if (next === "folder") {
                setPickedPlaceKey(placeKey);
                void openFolderPicker("folder");
                return;
              }
              setSource(next);
              setError(null);
            }}
            folderName={folderName}
            setFolderName={setFolderName}
            folderValid={folderValid}
            repository={repository}
            setRepository={setRepository}
            destination={
              newFolder
                ? folderDestination || destinationDirectory || ""
                : mode === "empty" && !device
                  ? ""
                  : destination
            }
            pickFolder={() => {
              setPickerFocus("destination");
              setPickedPlaceKey(placeKey);
              void openFolderPicker();
            }}
            ready={sourceReady}
            busy={submitting || pickingNative}
            error={error ?? setup.cloneError}
            pending={setup.pending}
            progress={setup.progress}
            submit={() => void submit()}
            close={close}
          />
        ) : (
          <form
            className="flex h-full min-h-0 flex-1 flex-col sm:flex-row"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            {phone && (
              <header className="flex min-h-12.5 items-center gap-3 px-4.5">
                <button
                  type="button"
                  data-pac-phone-circle=""
                  aria-label={gt({ context: "button, closes the dialog" })`Close`}
                  onClick={close}
                >
                  <XIcon size={20} />
                </button>
                <div className="me-14 min-w-0 flex-1 text-center">
                  <DialogTitle>{gt`New project`}</DialogTitle>
                </div>
              </header>
            )}
            {/* Left Sidebar: Computer / Device Picker */}
            <aside className="flex shrink-0 flex-col border-b border-border bg-muted/35 sm:w-[16.5rem] sm:border-r sm:border-b-0 dark:bg-foreground/[0.025]">
              {!phone && (
                <div className="flex items-start justify-between gap-2 px-5 pt-5 pb-3">
                  <div className="flex min-w-0 flex-col gap-1">
                    <DialogTitle>{<T>New project</T>}</DialogTitle>
                    <DialogDescription>
                      <span className="flex items-center gap-1.5 text-xs">
                        <PacStatusDot status={onlineCount > 0 ? "online" : "offline"} />
                        <span>
                          {gt`${plural({ count: onlineCount }, { one: part`${{ count: onlineCount }} online`, other: part`${{ count: onlineCount }} online` })}`}
                        </span>
                      </span>
                    </DialogDescription>
                  </div>
                  <button
                    type="button"
                    aria-label={gt({ context: "button, closes the dialog" })`Close`}
                    onClick={close}
                    className="grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-foreground/6 hover:text-foreground sm:hidden"
                  >
                    <XIcon size={15} />
                  </button>
                </div>
              )}
              <div className="px-5 pb-1.5">
                <h3 className="text-2xs font-medium text-muted-foreground">
                  <T>Where to work</T>
                </h3>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">{placeRows}</div>
            </aside>

            {/* Right Pane: Project Setup & Folder Picker */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-popover">
              {!phone && (
                <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-6 py-4">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {place ? (
                      <>
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-foreground">
                          <PlaceGlyph place={place} className="size-4" />
                        </span>
                        <div className="flex min-w-0 flex-col">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-sm font-semibold text-foreground">
                              {placeName}
                            </span>
                            {isLocal ? (
                              <span className="shrink-0 rounded-full bg-foreground/7 px-2 py-0.5 text-2xs font-medium text-muted-foreground">
                                <T>This device</T>
                              </span>
                            ) : null}
                          </div>
                          <span className="truncate text-xs text-muted-foreground">
                            {<T>Choose which computer will hold the project folder.</T>}
                          </span>
                        </div>
                      </>
                    ) : (
                      <span className="text-sm font-medium text-muted-foreground">
                        <T>Select a computer</T>
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    aria-label={gt({ context: "button, closes the dialog" })`Close`}
                    onClick={close}
                    className="hidden size-8 shrink-0 place-items-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus sm:grid"
                  >
                    <XIcon size={15} />
                  </button>
                </header>
              )}
              <div
                className={cn(
                  "flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5",
                  computer === null && "opacity-50",
                )}
                data-phone-source={phone ? "" : undefined}
                inert={computer === null}
              >
                {hostPicker}

                {device === null ? (
                  <div
                    role="group"
                    data-phone-segments={phone ? "" : undefined}
                    aria-label={gt`Project source`}
                    className="inline-flex max-w-full flex-wrap items-center gap-1 self-start rounded-full border border-foreground/12 bg-card p-1"
                  >
                    {(onSpaceProject
                      ? (["empty", "folder", "clone"] as const)
                      : (["clone", "folder", "empty"] as const)
                    ).map((value) => {
                      const active = mode === value;
                      return (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={active}
                          onClick={() => {
                            setSource(value);
                            setBrowsing(null);
                            setError(null);
                          }}
                          className={cn(
                            "inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus",
                            active
                              ? "bg-pac-action font-medium text-pac-ink shadow-xs"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {phone ? (
                            value === "clone" ? (
                              gt`Clone repository`
                            ) : value === "folder" ? (
                              gt`Open folder`
                            ) : (
                              gt`Empty project`
                            )
                          ) : value === "clone" ? (
                            <>
                              <GitBranchIcon size={13} aria-hidden />
                              <T>Clone a repository</T>
                            </>
                          ) : value === "folder" ? (
                            <>
                              <FolderOpenIcon size={13} aria-hidden />
                              <T>Open a folder</T>
                            </>
                          ) : (
                            <>
                              <FolderPlusIcon size={13} aria-hidden />
                              {<T>Empty project</T>}
                            </>
                          )}
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                {/* Folder Mode (and Linked Devices) */}
                {isFolderMode ? (
                  folderPath.trim() === "" ? (
                    <FolderSelectionPanel
                      placeName={placeName}
                      usesNativePicker={usesNativePicker}
                      busy={pickingNative}
                      disabled={computer === null || pickingNative}
                      onClick={() => void openFolderPicker()}
                    />
                  ) : (
                    <div
                      data-pac-destination
                      className="flex items-center gap-4 rounded-2xl border border-border bg-card/65 p-4"
                    >
                      <FileFolderIcon size={50} className="shrink-0" />
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="truncate text-sm font-semibold text-foreground">
                          {pickedFolderTitle || placeName}
                        </span>
                        <span className="flex min-w-0 font-mono text-xs text-muted-foreground">
                          <MiddleTruncate value={destination} />
                        </span>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={computer === null || pickingNative}
                        onClick={() => void openFolderPicker()}
                      >
                        {pickingNative
                          ? gt`Opening…`
                          : gt({ context: "verb, pick a different folder" })`Change`}
                      </Button>
                    </div>
                  )
                ) : null}

                {/* Clone Repository Mode */}
                {device === null && mode === "clone" ? (
                  <div className="flex flex-col gap-4">
                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor="pac-new-project-repo"
                        className="text-xs font-medium text-foreground"
                      >
                        <T>Repository URL</T>
                      </label>
                      <Input
                        id="pac-new-project-repo"
                        aria-label={gt`Repository URL`}
                        autoFocus={!phone}
                        font="mono"
                        placeholder="github.com/owner/repository"
                        spellCheck={false}
                        value={repository}
                        onChange={(event) => setRepository(event.target.value)}
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-foreground">
                        <T>Destination</T>
                      </span>
                      <div
                        data-pac-destination
                        className="flex items-center gap-3 rounded-xl border border-border bg-card/60 px-3.5 py-2.5"
                      >
                        <FileFolderIcon size={24} className="shrink-0" />
                        <span className="flex min-w-0 flex-1 font-mono text-xs text-foreground/90">
                          {destination.length > 0 ? (
                            <MiddleTruncate value={destination} />
                          ) : (
                            <span className="text-muted-foreground">
                              <T>Default location</T>
                            </span>
                          )}
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={computer === null || pickingNative}
                          onClick={() => void openFolderPicker()}
                        >
                          {pickingNative
                            ? gt`Opening…`
                            : gt({ context: "verb, pick a different folder" })`Change`}
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : null}

                {/* Empty Project Mode */}
                {device === null && mode === "empty" ? (
                  <div className="flex flex-col gap-4">
                    <div className="flex flex-col gap-1.5">
                      <label
                        htmlFor="pac-new-project-name"
                        className="text-xs font-medium text-foreground"
                      >
                        {<T>Project name</T>}
                      </label>
                      <Input
                        id="pac-new-project-name"
                        aria-label={gt`Project name`}
                        autoFocus={!phone}
                        placeholder={gt`Project name`}
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                      />
                    </div>
                    {
                      <div className="flex flex-col gap-1.5">
                        <span className="text-xs font-medium text-foreground">
                          <T>Location</T>
                        </span>
                        <div
                          data-pac-destination
                          className="flex items-center gap-3 rounded-xl border border-border/80 bg-muted/25 px-3.5 py-2.5"
                        >
                          <FileFolderIcon size={24} className="shrink-0" />
                          <span className="flex min-w-0 flex-1 font-mono text-xs text-muted-foreground">
                            {destination.length > 0 ? (
                              <MiddleTruncate value={destination} />
                            ) : (
                              <T>Default location</T>
                            )}
                          </span>
                        </div>
                      </div>
                    }
                  </div>
                ) : null}

                {error ? (
                  <p role="alert" className="text-sm text-destructive-foreground">
                    {error}
                  </p>
                ) : null}
              </div>

              {/* Footer */}
              <footer className="flex shrink-0 flex-col-reverse gap-2 border-t border-border bg-muted/35 px-6 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                {!phone && (
                  <p
                    data-pac-new-project-summary
                    className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
                  >
                    {computer && plan.ok ? (
                      <>
                        {place !== null ? (
                          <PlaceGlyph place={place} className="size-3.5 shrink-0" badge={false} />
                        ) : null}
                        <span className="min-w-0 truncate">
                          {plan.kind === "device" || plan.kind === "folder" ? (
                            <T>
                              Will open <Var>{plan.name}</Var> on “<Var>{placeName}</Var>”
                            </T>
                          ) : (
                            <T>
                              Will create <Var>{plan.name}</Var> on “<Var>{computer.label}</Var>”
                            </T>
                          )}
                        </span>
                      </>
                    ) : null}
                  </p>
                )}
                <div className="flex shrink-0 flex-col-reverse gap-2 sm:flex-row">
                  {!phone && (
                    <Button type="button" variant="outline" onClick={close}>
                      <T>Cancel</T>
                    </Button>
                  )}
                  <Button type="submit" disabled={!plan.ok || submitting}>
                    {submitting
                      ? gt`Creating…`
                      : phone && isFolderMode
                        ? gt`Open folder`
                        : gt`Create project`}
                  </Button>
                </div>
              </footer>
            </div>
          </form>
        )}
      </DialogPopup>
    </Dialog>
  );
}

/**
 * The icon of a place: a cloud for a cloud computer, the system's mark for a device or this machine.
 * Pass `badge={false}` where the icon sits inline with text at text size: there the system badge
 * would cover the whole cloud.
 */
export function PlaceGlyph(props: {
  readonly place: PacWorkPlace;
  readonly className?: string | undefined;
  readonly badge?: boolean;
}) {
  const { place } = props;
  if (place.kind === "device") {
    return <PacPlaceIcon kind="device" os={place.device.os} className={props.className} />;
  }
  const computer = place.computer;
  return (
    <PacPlaceIcon
      kind={computer.isLocal ? "device" : "cloud"}
      os={computer.os ?? computer.platform}
      className={props.className}
      badge={props.badge ?? true}
    />
  );
}

export function usePlaceStatus(place: PacWorkPlace): {
  readonly dot: PacComputer["status"];
  readonly line: string;
} {
  const gt = useGT();
  if (place.kind === "computer") {
    const { computer } = place;
    const status =
      computer.status === "online"
        ? gt({ context: "computer status" })`Online`
        : computer.status === "connecting"
          ? gt`Connecting…`
          : gt({ context: "computer status" })`Offline`;
    const parts = [status, computer.isLocal ? null : gt`Cloud computer`, computer.platform].filter(
      (part): part is string => part !== null && part !== "",
    );
    return { dot: computer.status, line: parts.join(" · ") };
  }
  const { device } = place;
  const status =
    device.blocker === null
      ? place.hosts.length > 0
        ? gt({ context: "computer status" })`Online`
        : gt`Connection unverified`
      : device.blocker === "offline"
        ? gt({ context: "computer status" })`Offline`
        : device.blocker === "control-off"
          ? gt`“Let cloud computers control this device” is off there`
          : gt`Open Pac on that device once to set it up`;
  const platform = pacPlatformLabel(device.os);
  return {
    dot: place.available ? "online" : "offline",
    line: platform ? `${status} · ${platform}` : status,
  };
}

function PlaceSidebarRow(props: { readonly place: PacWorkPlace; readonly selected: boolean }) {
  const { place, selected } = props;
  const name = place.kind === "computer" ? place.computer.label : place.device.name;
  return (
    <Radio.Root
      nativeButton
      render={<button type="button" />}
      value={place.key}
      aria-label={name}
      disabled={!place.available}
      data-pac-place={place.key}
      {...(place.kind === "computer"
        ? { "data-pac-computer-card": place.computer.environmentId }
        : { "data-pac-work-place": place.device.slug })}
      className={cn(
        "flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus disabled:cursor-not-allowed disabled:opacity-50",
        selected
          ? "border-foreground/15 bg-card text-foreground shadow-xs dark:border-foreground/18 dark:bg-foreground/10 dark:shadow-none"
          : "border-transparent text-foreground/85 hover:bg-foreground/5 hover:text-foreground",
      )}
    >
      <PlaceDetails place={place} selected={selected} />
    </Radio.Root>
  );
}

function PlaceDetails({ place, selected }: { place: PacWorkPlace; selected: boolean }) {
  const status = usePlaceStatus(place);
  const name = place.kind === "computer" ? place.computer.label : place.device.name;
  const local = isLocalPacWorkPlace(place);
  return (
    <>
      <span
        className={cn(
          "flex size-8 shrink-0 items-center justify-center rounded-lg border bg-popover text-foreground",
          selected ? "border-foreground/20" : "border-border",
        )}
      >
        <PlaceGlyph place={place} className="size-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium leading-4.5">
          <span className="min-w-0 truncate">{name}</span>
          {local ? (
            <span className="shrink-0 rounded-full bg-foreground/8 px-1.5 py-0.5 text-3xs font-medium leading-3 text-muted-foreground">
              <T>Local</T>
            </span>
          ) : null}
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-2xs leading-4 text-muted-foreground">
          <PacStatusDot status={status.dot} />
          <span className="min-w-0 truncate">{status.line}</span>
        </span>
      </span>
    </>
  );
}
