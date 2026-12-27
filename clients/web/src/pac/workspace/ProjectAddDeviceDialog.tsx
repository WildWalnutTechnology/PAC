import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import {
  COMPUTER_LINK,
  type PacDeviceTargetRole,
  type PacProjectDeviceConfig,
  type PacProjectDeviceTarget,
  type PacProjectWorkspaceMode,
} from "@t3tools/pac-contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  CheckIcon,
  LaptopIcon,
  MonitorSmartphoneIcon,
  PlusIcon,
  RefreshCwIcon,
  ServerIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { openAddProjectToMachine } from "~/components/AddProjectToMachineDialog";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { toastManager } from "~/components/ui/toast";
import { useAddProjectTargets } from "~/hooks/useAddProjectTargets";
import { useLogicalProjectEnvironments } from "~/hooks/useLogicalProjectEnvironments";
import { cn } from "~/lib/utils";
import { useProject } from "~/state/entities";

import { pacPagePath } from "../pages.logic";
import { usePacApiFor } from "../usePacApi";
import { PacDeviceFolderButton } from "./FolderPicker";
import { reloadPacComputerLink, usePacComputerLink } from "./useComputerLink";

const DEVICE_ROLES: readonly PacDeviceTargetRole[] = ["workspace", "build", "test", "runtime"];

interface ProjectAddDeviceTarget {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}

/**
 * Opened from the workspace card's context menu.
 * Lets the user connect and match the current project to one or more linked devices or computers
 * directly in place without leaving the workspace.
 */
export function ProjectAddDeviceDialog(props: {
  readonly project: ProjectAddDeviceTarget;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const router = useRouter();
  const { project } = props;
  const projectRef = scopeProjectRef(project.environmentId, project.id);
  const envProject = useProject(projectRef);
  const logicalEnvironments = useLogicalProjectEnvironments(envProject, false);
  const cloneTargets = useAddProjectTargets(envProject, logicalEnvironments);

  const api = usePacApiFor(project.environmentId);
  const link = usePacComputerLink(project.environmentId);

  const [mode, setMode] = useState<PacProjectWorkspaceMode>("cloud-primary");
  const [targets, setTargets] = useState<PacProjectDeviceTarget[]>([]);
  const [primaryTargetId, setPrimaryTargetId] = useState("");
  const [defaultBuildTargetId, setDefaultBuildTargetId] = useState("");
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const configPath = COMPUTER_LINK.projectConfig.replace(
    ":projectId",
    encodeURIComponent(project.id),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads this project's existing device bindings from the host runtime.
  useEffect(() => {
    if (!api) return;
    let active = true;
    const url = `${configPath}?workspaceRoot=${encodeURIComponent(project.workspaceRoot)}`;
    void api
      .get<PacProjectDeviceConfig | null>(url)
      .then((existing) => {
        if (!active) return;
        if (existing) {
          setMode(existing.workspaceMode);
          setTargets(existing.targets);
          setPrimaryTargetId(existing.primaryTargetId ?? existing.targets[0]?.id ?? "");
          setDefaultBuildTargetId(existing.defaultBuildTargetId ?? existing.targets[0]?.id ?? "");
        }
        setLoadingConfig(false);
      })
      .catch(() => {
        if (active) setLoadingConfig(false);
      });
    return () => {
      active = false;
    };
  }, [api, configPath, project.workspaceRoot]);

  const toggleDevice = (slug: string) => {
    const existing = targets.find((t) => t.deviceSlug === slug);
    if (existing) {
      const next = targets.filter((t) => t.deviceSlug !== slug);
      setTargets(next);
      if (primaryTargetId === existing.id) setPrimaryTargetId(next[0]?.id ?? "");
      if (defaultBuildTargetId === existing.id) setDefaultBuildTargetId(next[0]?.id ?? "");
      return;
    }
    const dev = link.devices.find((d) => d.slug === slug);
    if (!dev) return;
    const titleLower = project.title.trim().toLowerCase();
    const matchedFolder =
      dev.projects.find((item) => item.name.trim().toLowerCase() === titleLower) ?? dev.projects[0];
    const nextTarget: PacProjectDeviceTarget = {
      id: dev.slug,
      deviceSlug: dev.slug,
      os: dev.os,
      roles: mode === "device-primary" && targets.length === 0 ? ["workspace", "build"] : ["build"],
      remoteRoot: matchedFolder?.remotePath ?? "",
    };
    setTargets((prev) => [...prev, nextTarget]);
    if (!defaultBuildTargetId) setDefaultBuildTargetId(nextTarget.id);
    if (mode === "device-primary" && !primaryTargetId) setPrimaryTargetId(nextTarget.id);
  };

  const toggleRole = (slug: string, role: PacDeviceTargetRole) => {
    setTargets((prev) =>
      prev.map((target) => {
        if (target.deviceSlug !== slug) return target;
        const has = target.roles.includes(role);
        const nextRoles = has ? target.roles.filter((r) => r !== role) : [...target.roles, role];
        return { ...target, roles: nextRoles.length > 0 ? nextRoles : ["build"] };
      }),
    );
  };

  const updateRemoteRoot = (slug: string, remoteRoot: string) => {
    setTargets((prev) =>
      prev.map((target) => (target.deviceSlug === slug ? { ...target, remoteRoot } : target)),
    );
  };

  const handleSave = async () => {
    if (!api) return;
    setSaving(true);
    setError(null);
    try {
      await api.put(configPath, {
        workspaceRoot: project.workspaceRoot,
        workspaceMode: mode,
        ...(mode === "device-primary" && primaryTargetId ? { primaryTargetId } : {}),
        ...(defaultBuildTargetId ? { defaultBuildTargetId } : {}),
        targets: targets.map((t) => ({
          ...t,
          ...(t.remoteRoot?.trim()
            ? { remoteRoot: t.remoteRoot.trim() }
            : { remoteRoot: undefined }),
        })),
      });
      reloadPacComputerLink(project.environmentId);
      toastManager.add({
        type: "success",
        title: gt`Updated devices for ${{ project: project.title }}`,
      });
      props.onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Could not save device settings`);
    }
    setSaving(false);
  };

  const hasLinkDevices = Boolean(api && link.state?.available && link.devices.length > 0);
  const canSaveLink = Boolean(api && link.state?.available);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) props.onClose();
      }}
    >
      <DialogPopup data-pac-task-dialog="" className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{gt`Add device`}</DialogTitle>
          <DialogDescription>
            {gt`Connect and match “${{ project: project.title }}” to your linked devices or computers.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            {/* Section 1: Linked devices on this cloud computer (COMPUTER_LINK) */}
            {canSaveLink ? (
              <div className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    {gt`Connected devices`}
                  </span>
                  <button
                    type="button"
                    disabled={link.loading}
                    onClick={() => link.reload()}
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
                  >
                    <RefreshCwIcon
                      className={cn("size-3", link.loading && "motion-safe:animate-spin")}
                    />
                    {gt`Refresh`}
                  </button>
                </div>

                {hasLinkDevices ? (
                  <div className="flex flex-col gap-2">
                    {link.devices.map((dev) => {
                      const bound = targets.find((t) => t.deviceSlug === dev.slug) ?? null;
                      const online = dev.blocker === null;
                      return (
                        <div
                          key={dev.id}
                          className={cn(
                            "flex flex-col gap-2.5 rounded-xl border p-3 transition-colors",
                            bound
                              ? "border-foreground/25 bg-card"
                              : "border-border bg-muted/20 hover:bg-muted/35",
                          )}
                        >
                          <div className="flex items-center justify-between gap-3">
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span className="relative flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground">
                                <LaptopIcon className="size-4" />
                                <span
                                  aria-hidden
                                  className={cn(
                                    "absolute -right-0.5 -bottom-0.5 size-2 rounded-full border border-background",
                                    online ? "bg-pac-ok" : "bg-pac-dim",
                                  )}
                                />
                              </span>
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium text-foreground">
                                  {dev.name}
                                </p>
                                <p className="truncate text-xs text-muted-foreground">
                                  {dev.os}
                                  {dev.isLocal ? ` · ${gt`This computer`}` : ""}
                                  {!online ? ` · ${gt`Offline`}` : ""}
                                </p>
                              </div>
                            </div>
                            <Button
                              size="sm"
                              variant={bound ? "secondary" : "outline"}
                              disabled={loadingConfig || saving}
                              onClick={() => toggleDevice(dev.slug)}
                            >
                              {bound ? (
                                <>
                                  <CheckIcon className="size-3.5" />
                                  {gt`Matched`}
                                </>
                              ) : (
                                <>
                                  <PlusIcon className="size-3.5" />
                                  {gt`Match`}
                                </>
                              )}
                            </Button>
                          </div>

                          {bound ? (
                            <div className="flex flex-col gap-2 border-t border-border/60 pt-2.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-xs text-muted-foreground">{gt`Roles`}</span>
                                {DEVICE_ROLES.map((role) => (
                                  <Button
                                    key={role}
                                    size="xs"
                                    variant={bound.roles.includes(role) ? "secondary" : "ghost"}
                                    disabled={saving}
                                    onClick={() => toggleRole(dev.slug, role)}
                                  >
                                    {role}
                                  </Button>
                                ))}
                              </div>
                              <div className="flex min-w-0 items-center gap-2">
                                <Input
                                  size="sm"
                                  value={bound.remoteRoot ?? ""}
                                  disabled={saving}
                                  placeholder={
                                    mode === "device-primary"
                                      ? gt`Absolute project path on this device`
                                      : gt`Device folder path (optional)`
                                  }
                                  onChange={(event) =>
                                    updateRemoteRoot(dev.slug, event.target.value)
                                  }
                                />
                                <PacDeviceFolderButton
                                  device={dev}
                                  api={api}
                                  initialPath={bound.remoteRoot ?? ""}
                                  disabled={saving}
                                  onPick={(path) => updateRemoteRoot(dev.slug, path)}
                                />
                              </div>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-4 py-6 text-center">
                    <MonitorSmartphoneIcon className="size-5 text-muted-foreground" />
                    <p className="text-sm text-foreground">{gt`No connected devices yet`}</p>
                    <p className="text-xs text-muted-foreground">
                      {gt`Pair a Mac, Linux, or Windows device first, then match this project to it.`}
                    </p>
                  </div>
                )}

                {targets.length > 0 ? (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-muted/20 px-3 py-2">
                    <span className="text-xs text-muted-foreground">{gt`Workspace mode`}</span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="xs"
                        variant={mode === "cloud-primary" ? "default" : "outline"}
                        disabled={saving}
                        onClick={() => setMode("cloud-primary")}
                      >
                        {gt`Cloud primary`}
                      </Button>
                      <Button
                        size="xs"
                        variant={mode === "device-primary" ? "default" : "outline"}
                        disabled={saving}
                        onClick={() => setMode("device-primary")}
                      >
                        {gt`Device primary`}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Section 2: Clone & match onto another connected T3 machine (for Git projects) */}
            {cloneTargets.length > 0 ? (
              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  {gt`Other computers`}
                </span>
                <div className="flex flex-col gap-1.5">
                  {cloneTargets.map((machine) => (
                    <div
                      key={machine.environmentId}
                      className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/20 px-3 py-2"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <ServerIcon className="size-4 shrink-0 text-muted-foreground" />
                        <span className="truncate text-sm font-medium text-foreground">
                          {machine.label}
                        </span>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          props.onClose();
                          openAddProjectToMachine({
                            projectRef,
                            targetEnvironmentId: machine.environmentId,
                          });
                        }}
                      >
                        {gt`Connect`}
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {!canSaveLink && cloneTargets.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-4 py-6 text-center">
                <MonitorSmartphoneIcon className="size-5 text-muted-foreground" />
                <p className="text-sm text-foreground">{gt`No other devices available`}</p>
                <p className="text-xs text-muted-foreground">
                  {gt`Connect a cloud computer or pair another device to match this project across devices.`}
                </p>
              </div>
            ) : null}

            {error ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter className="justify-between">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              props.onClose();
              void router.navigate({ to: pacPagePath("settings", "hardware") });
            }}
          >
            {gt`Manage devices`}
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="outline" disabled={saving} onClick={props.onClose}>
              {gt`Cancel`}
            </Button>
            {canSaveLink ? (
              <Button disabled={loadingConfig || saving} onClick={() => void handleSave()}>
                {saving ? gt`Saving…` : gt`Save`}
              </Button>
            ) : null}
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
