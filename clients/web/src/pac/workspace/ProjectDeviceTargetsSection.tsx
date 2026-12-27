import type { EnvironmentId } from "@t3tools/contracts";
import {
  COMPUTER_LINK,
  type PacDeviceTargetRole,
  type PacProjectDeviceConfig,
  type PacWorkspaceSource,
  type PacProjectDeviceTarget,
  type PacProjectWorkspaceMode,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { PacDeviceFolderButton } from "./FolderPicker";
import { WorkspaceSourceList, WorkspaceSourcePicker } from "./WorkspaceSources";
import { saveWorkspaceSources } from "./workspaceSources.logic";
import { usePacApiFor } from "../usePacApi";
import { usePacComputerLink } from "./useComputerLink";

const ALL_ROLES: PacDeviceTargetRole[] = ["workspace", "build", "test", "runtime"];

type ProjectDeviceProps = {
  environmentId: EnvironmentId;
  projectId: string;
  workspaceRoot: string;
  disabled?: boolean;
};

export function ProjectDeviceTargetsSection(props: ProjectDeviceProps) {
  const [attempt, setAttempt] = useState(0);
  return (
    <ProjectDeviceConfig
      retry={() => setAttempt(attempt + 1)}
      key={JSON.stringify([props.environmentId, props.projectId, props.workspaceRoot, attempt])}
      {...props}
    />
  );
}

function ProjectDeviceConfig(props: ProjectDeviceProps & { retry: () => void }) {
  const gt = useGT();
  const api = usePacApiFor(props.environmentId);
  const link = usePacComputerLink(props.environmentId);
  const [sources, setSources] = useState<PacWorkspaceSource[]>([]);
  const [editing, setEditing] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [mode, setMode] = useState<PacProjectWorkspaceMode>("cloud-primary");
  const [targets, setTargets] = useState<PacProjectDeviceTarget[]>([]);
  const [primaryTargetId, setPrimaryTargetId] = useState<string>("");
  const [defaultBuildTargetId, setDefaultBuildTargetId] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const MODE_OPTIONS: { value: PacProjectWorkspaceMode; label: string; hint: string }[] = [
    {
      value: "cloud-primary",
      label: gt`Cloud computer`,
      hint: gt`Code stays on the cloud computer. Builds sync changed files to linked devices and map error paths back to this workspace.`,
    },
    {
      value: "device-primary",
      label: gt`Linked device`,
      hint: gt`Code stays on the primary device. The agent uses MCP tools to work with files and run builds there.`,
    },
  ];

  const roles: Record<PacDeviceTargetRole, string> = {
    workspace: gt`Workspace`,
    build: gt`Build`,
    test: gt`Test`,
    runtime: gt`Runtime`,
  };

  const configPath = COMPUTER_LINK.projectConfig.replace(
    ":projectId",
    encodeURIComponent(props.projectId),
  );

  const loadError = gt`An error occurred.`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load the selected project's saved links and discard stale replies.
  useEffect(() => {
    let active = true;
    if (!api) return;
    void api
      .get<PacProjectDeviceConfig | null>(configPath, {
        query: { workspaceRoot: props.workspaceRoot },
      })
      .then(
        (existing) => {
          if (!active) return;
          setSources(Array.isArray(existing?.sources) ? existing.sources : []);
          setMode(existing?.workspaceMode ?? "cloud-primary");
          setTargets(existing?.targets ?? []);
          setPrimaryTargetId(existing?.primaryTargetId ?? existing?.targets[0]?.id ?? "");
          setDefaultBuildTargetId(existing?.defaultBuildTargetId ?? existing?.targets[0]?.id ?? "");
          setLoading(false);
        },
        (cause: unknown) => {
          if (active) setSourceError(cause instanceof Error ? cause.message : loadError);
        },
      );
    return () => {
      active = false;
    };
  }, [api, configPath, props.workspaceRoot, loadError]);

  if (!api) return null;
  const links = (
    <SettingsSection title={gt`Workspace files`}>
      <div className="px-3 py-2 sm:px-4">
        {editing ? (
          <div className="flex h-[min(32rem,70vh)] overflow-hidden rounded-xl border border-border">
            <WorkspaceSourcePicker
              embedded
              environmentId={props.environmentId}
              items={sources}
              cancel={() => setEditing(false)}
              confirm={(items) => {
                setSaving(true);
                setSourceError(null);
                void saveWorkspaceSources(api, props.projectId, props.workspaceRoot, items)
                  .then(
                    () => {
                      setSources(items);
                      setEditing(false);
                    },
                    (cause: unknown) =>
                      setSourceError(
                        cause instanceof Error ? cause.message : gt`An error occurred.`,
                      ),
                  )
                  .finally(() => setSaving(false));
              }}
              busy={saving}
            />
          </div>
        ) : (
          <WorkspaceSourceList
            items={sources}
            edit={props.disabled || loading || saving ? undefined : () => setEditing(true)}
          />
        )}
        {sourceError && (
          <p role="alert" className="text-xs text-destructive-foreground">
            {sourceError}
            {loading && (
              <Button type="button" size="xs" variant="outline" onClick={props.retry}>
                {gt`Retry`}
              </Button>
            )}
          </p>
        )}
      </div>
    </SettingsSection>
  );
  if (loading || !link.state?.available) return links;

  const addDeviceTarget = (slug: string) => {
    const dev = link.devices.find((d) => d.slug === slug);
    if (!dev || targets.some((t) => t.deviceSlug === slug)) return;
    const nextTarget: PacProjectDeviceTarget = {
      id: dev.slug,
      deviceSlug: dev.slug,
      os: dev.os,
      roles: mode === "device-primary" && targets.length === 0 ? ["workspace", "build"] : ["build"],
      remoteRoot: dev.projects[0]?.remotePath ?? "",
    };
    const nextTargets = [...targets, nextTarget];
    setTargets(nextTargets);
    if (!defaultBuildTargetId) setDefaultBuildTargetId(nextTarget.id);
    if (mode === "device-primary" && !primaryTargetId) setPrimaryTargetId(nextTarget.id);
  };

  const removeTarget = (id: string) => {
    const next = targets.filter((t) => t.id !== id);
    setTargets(next);
    if (primaryTargetId === id) setPrimaryTargetId(next[0]?.id ?? "");
    if (defaultBuildTargetId === id) setDefaultBuildTargetId(next[0]?.id ?? "");
  };

  const toggleRole = (id: string, role: PacDeviceTargetRole) => {
    setTargets((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        const has = t.roles.includes(role);
        const nextRoles = has ? t.roles.filter((r) => r !== role) : [...t.roles, role];
        return { ...t, roles: nextRoles.length > 0 ? nextRoles : ["build"] };
      }),
    );
  };

  const updateRemoteRoot = (id: string, remoteRoot: string) => {
    setTargets((prev) => prev.map((t) => (t.id === id ? { ...t, remoteRoot } : t)));
  };

  const saveConfig = async () => {
    if (!api) return;
    setSaving(true);
    setStatusMsg(null);
    try {
      await api.put(configPath, {
        sources,
        workspaceRoot: props.workspaceRoot,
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
      setStatusMsg(gt`Workspace and build settings saved.`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : gt`Could not save settings.`);
    }
    setSaving(false);
  };

  const availableToAdd = link.devices.filter((d) => !targets.some((t) => t.deviceSlug === d.slug));

  const topology = (
    <SettingsSection title={gt`Multi-device workspace and remote builds`}>
      <p className="px-3 pb-1 text-xs leading-relaxed text-muted-foreground sm:px-4">
        {gt`Choose where to keep the code and link macOS, Linux or Windows devices to build, test or run the project.`}
      </p>
      <SettingsRow
        title={gt`Workspace mode`}
        description={MODE_OPTIONS.find((m) => m.value === mode)?.hint ?? ""}
        control={
          <div className="flex flex-wrap gap-2">
            {MODE_OPTIONS.map((opt) => (
              <Button
                key={opt.value}
                size="sm"
                variant={mode === opt.value ? "default" : "outline"}
                disabled={props.disabled || loading}
                onClick={() => setMode(opt.value)}
              >
                {opt.label}
              </Button>
            ))}
          </div>
        }
      />

      <SettingsRow
        title={gt`Linked devices`}
        description={
          targets.length === 0
            ? gt`No devices linked. Linking a device gives the agent access to the MCP tools for this mode.`
            : gt`Linked devices: ${{ count: targets.length }}. Builds can run in parallel.`
        }
        control={
          availableToAdd.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {availableToAdd.map((dev) => (
                <Button
                  key={dev.id}
                  size="sm"
                  variant="outline"
                  disabled={props.disabled}
                  onClick={() => addDeviceTarget(dev.slug)}
                >
                  + {dev.name} ({dev.os})
                </Button>
              ))}
            </div>
          ) : null
        }
      />

      {targets.length > 0 ? (
        <div className="flex flex-col gap-3 px-4 pb-3">
          {targets.map((target) => (
            <div
              key={target.id}
              className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/20 p-3 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="font-medium">
                  {target.deviceSlug} <span className="text-muted-foreground">({target.os})</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {mode === "device-primary" ? (
                    <Button
                      size="xs"
                      variant={primaryTargetId === target.id ? "default" : "outline"}
                      disabled={props.disabled}
                      onClick={() => setPrimaryTargetId(target.id)}
                    >
                      {gt`Primary workspace`}
                    </Button>
                  ) : null}
                  <Button
                    size="xs"
                    variant={defaultBuildTargetId === target.id ? "default" : "outline"}
                    disabled={props.disabled}
                    onClick={() => setDefaultBuildTargetId(target.id)}
                  >
                    {gt`Default build device`}
                  </Button>
                  <Button
                    size="xs"
                    variant="destructive-outline"
                    disabled={props.disabled}
                    onClick={() => removeTarget(target.id)}
                  >
                    {gt`Remove`}
                  </Button>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted-foreground">{gt`Roles:`}</span>
                {ALL_ROLES.map((role) => (
                  <Button
                    key={roles[role]}
                    size="xs"
                    variant={target.roles.includes(role) ? "secondary" : "ghost"}
                    disabled={props.disabled}
                    onClick={() => toggleRole(target.id, role)}
                  >
                    {roles[role]}
                  </Button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <span className="shrink-0 text-muted-foreground">{gt`Remote path:`}</span>
                <Input
                  size="sm"
                  value={target.remoteRoot ?? ""}
                  disabled={props.disabled}
                  placeholder={
                    mode === "device-primary"
                      ? gt`Required: absolute project path on the device`
                      : gt`Leave blank to use the PAC cache on the device`
                  }
                  onChange={(e) => updateRemoteRoot(target.id, e.target.value)}
                />
                <PacDeviceFolderButton
                  api={api}
                  device={link.devices.find((device) => device.slug === target.deviceSlug)}
                  initialPath={target.remoteRoot ?? ""}
                  disabled={!!props.disabled || saving}
                  onPick={(path) => updateRemoteRoot(target.id, path)}
                />
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <SettingsRow
        title={gt`Device settings`}
        description={
          statusMsg ?? gt`Changes apply immediately to agent conversations in this project.`
        }
        control={
          <Button size="sm" disabled={props.disabled || saving} onClick={() => void saveConfig()}>
            {saving ? gt`Saving…` : gt`Save settings`}
          </Button>
        }
      />
    </SettingsSection>
  );
  return (
    <>
      {links}
      {topology}
    </>
  );
}
