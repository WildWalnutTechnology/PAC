
import { trackSubmission } from "../submissionAnalytics";
import {
  CLI_TOOLS,
  MEMORY_API,
  TOOLKIT,
  mcpServerFromPreset,
  type McpServerAdd,
  type McpServerPreview,
  type PacCliToolUpdateResult,
} from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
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
import { Spinner } from "~/components/ui/spinner";
import { useEnvironmentScopeDenied } from "~/state/session";

import { availableServerName } from "../settings/connectorStatus.logic";
import {
  AddServerDialog,
  LocalServerSetup,
  OAuthDialog,
  RemoteServerDialog,
  ToolPreviewList,
} from "../settings/ConnectorsPage";
import { InstallSkillDialog } from "../settings/SkillsPage";
import { usePacCompact } from "../shell/pacPhone";
import { CopyPillButton, InlineError, ScopeTag, SettingsNote } from "../settings/ui";
import { usePacApi, usePacComputer } from "../usePacApi";
import { detected, marketInstallPlan, type CuratedExtension } from "./extensionCatalog.logic";
import type { AiosInventory } from "./useAiosInventory";

type Server = Extract<CuratedExtension, { kind: "mcp" }>;
interface Props {
  readonly items: readonly CuratedExtension[];
  readonly inventory: AiosInventory;
  readonly onClose: () => void;
  readonly onAdded: (item: CuratedExtension) => void;
}

export function ExtensionDialog({ items, inventory, onAdded, onClose }: Props) {
  const item = items[0]!;
  const available = (entry: Server): Server => {
    if (detected(entry, inventory) !== "matched") return entry;
    const id = availableServerName(entry.preset.id, inventory.servers.data?.servers ?? []);
    return { ...entry, preset: { ...entry.preset, id } };
  };
  const added = (entry: CuratedExtension) => {
    inventory[entry.kind === "mcp" ? "servers" : entry.kind === "cli" ? "cli" : "skills"].reload();
    onAdded(entry);
  };
  if (items.length === 1 && item.kind === "skill")
    return (
      <InstallSkillDialog
        initialGit={item.url}
        report={inventory.skills.data}
        reportError={inventory.skills.error}
        onClose={onClose}
        onInstalled={() => {
          added(item);
          onClose();
        }}
      />
    );
  if (items.length === 1 && item.kind === "mcp")
    return (
      <ConnectServer
        item={available(item)}
        onClose={onClose}
        onAdded={() => {
          added(item);
          onClose();
        }}
      />
    );
  return (
    <InstallSelection
      items={items.map((entry) => (entry.kind === "mcp" ? available(entry) : entry))}
      inventory={inventory}
      onAdded={added}
      onClose={onClose}
    />
  );
}

function needsDiscovery({ preset }: Server) {
  return preset.id.startsWith("market-") && preset.connect.transport === "http" && !preset.secret;
}

function needsSeparateSetup(entry: Server) {
  const { connect } = entry.preset;
  return (
    connect.transport === "oauth" ||
    needsDiscovery(entry) ||
    (connect.transport === "stdio" && !!(connect.credentials || connect.setup))
  );
}

function ConnectServer({
  item,
  onClose,
  onAdded,
}: {
  item: Server;
  onClose: () => void;
  onAdded: () => void;
}) {
  const { preset } = item;
  if (preset.connect.transport === "oauth")
    return <OAuthDialog preset={preset} title={item.title} onClose={onClose} onAdded={onAdded} />;
  if (needsDiscovery(item) && preset.connect.transport === "http")
    return (
      <RemoteServerDialog
        server={{ name: preset.id, url: preset.connect.url }}
        title={item.title}
        onClose={onClose}
        onAdded={onAdded}
      />
    );
  return <AddServerDialog preset={preset} onClose={onClose} onAdded={onAdded} />;
}

function InstallSelection({ items, inventory, onAdded, onClose }: Props) {
  const gt = useGT();
  const compact = usePacCompact();
  const api = usePacApi();
  const { computer } = usePacComputer();
  const denied = useEnvironmentScopeDenied(computer?.environmentId ?? null, "terminal:operate");
  const [selected, setSelected] = useState([items[0]!.key]);
  const [done, setDone] = useState<string[]>([]);
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [shared, setShared] = useState(false);
  const [previews, setPreviews] = useState<
    Record<string, { request: McpServerAdd; preview: McpServerPreview }>
  >({});
  const [oauth, setOauth] = useState<Server[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const mounted = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A computer switch must stop the remaining installs after the current request.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const rows = items.map((item) => {
    const state = detected(item, inventory);
    const installed = done.includes(item.key) || (state !== undefined && state !== "matched");
    const plan =
      item.kind === "cli"
        ? marketInstallPlan(item.id, inventory.cli.data, computer?.os ?? "")
        : undefined;
    const supported =
      item.kind === "cli"
        ? plan?.canRun && !denied
        : item.kind === "skill"
          ? inventory.skills.data &&
            (!item.url.includes("/tree/") || inventory.skills.data.githubFolders)
          : !!inventory.servers.data;
    return {
      item,
      installed,
      plan,
      supported,
      checked: selected.includes(item.key) && !installed && supported,
    };
  });
  const pending = rows.filter((row) => row.checked);
  const servers = pending
    .map((row) => row.item)
    .filter((entry): entry is Server => entry.kind === "mcp");
  const validate = servers.filter(
    (entry) => !needsSeparateSetup(entry) && previews[entry.key]?.request.name !== entry.preset.id,
  );
  const missing = servers.some((entry) => entry.preset.secret && !secrets[entry.key]?.trim());
  const single = items.length === 1;
  const submit = async () => {
    if (busy || !api || !pending.length || missing) return;
    setBusy(true);
    setError(null);
    const install = async () => {
      if (validate.length) {
        for (const server of validate) {
          if (!mounted.current) return;
          const request = mcpServerFromPreset(server.preset, secrets[server.key] ?? "");
          const preview = await api.post<McpServerPreview>(TOOLKIT.validate, request);
          if (!preview.valid || !preview.tools?.length)
            throw new Error(gt`Could not connect to ${{ name: server.title }}.`);
          setPreviews((current) => ({ ...current, [server.key]: { request, preview } }));
        }
        return;
      }
      const auth: Server[] = [];
      for (const { item, plan } of pending) {
        if (!mounted.current) return;
        if (item.kind === "mcp") {
          if (needsSeparateSetup(item)) {
            auth.push(item);
            continue;
          }
          await trackSubmission(api, "mcp_server_add", () =>
            api.post(TOOLKIT.servers, previews[item.key]!.request),
          );
        } else if (item.kind === "skill") {
          await trackSubmission(api, "skill_install", () =>
            api.post(MEMORY_API.skills, { git: item.url, shared }),
          );
        } else {
          const result = await trackSubmission(
            api,
            "cli_tool_install",
            () => api.post<PacCliToolUpdateResult>(CLI_TOOLS.install(plan!.id)),
            (installed) => installed.ok,
          );
          if (!result.ok) {
            const guidance = {
              "package-present": gt`The npm package folder is in use. Check the existing installation and PATH before trying again.`,
              "missing-command": gt`Installation finished but the command is missing. Check PATH and refresh CLI tools.`,
              permission: gt`The package manager cannot write to the installation folder. Ask the computer administrator for help.`,
              network: gt`Check the computer’s network connection and try the installation again.`,
              timeout: gt`Installation timed out. Refresh CLI tools to check whether it finished before trying again.`,
              manager: gt`The package manager could not install this tool. Check available space and refresh CLI tools before trying again.`,
            };
            const message = result.installFailure && guidance[result.installFailure];
            throw new Error(
              message || result.output || gt`Installation failed. Refresh the CLI tools list and try again.`,
            );
          }
        }
        setDone((current) => [...current, item.key]);
        onAdded(item);
      }
      if (auth.length) setOauth(auth);
      else onClose();
    };
    try {
      await install();
    } catch (cause) {
      setError(cause);
    }
    setBusy(false);
  };
  const current = oauth[0];
  if (current)
    return (
      <ConnectServer
        key={current.key}
        item={current}
        onClose={onClose}
        onAdded={() => {
          onAdded(current);
          if (oauth.length === 1) onClose();
          else setOauth(oauth.slice(1));
        }}
      />
    );
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogPopup
        data-pac-task-dialog=""
        data-aios-popup={(undefined)}
        variant={("default")}
        className={("max-w-lg")}
      >
        <DialogHeader>
          <DialogTitle>{gt`Install ${{ name: items[0]!.title }}`}</DialogTitle>
          <DialogDescription>
            <ScopeTag scope="computer" computer={computer} />
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            {rows.map(({ item, installed, supported, checked, plan }) => {
              const preset = item.kind === "mcp" ? item.preset : undefined;
              const target = preset?.connect;
              const detail = target
                ? target.transport === "stdio"
                  ? [target.command, ...target.args].join(" ")
                  : target.url
                : plan?.command;
              return (
                <div
                  data-aios-install-row=""
                  key={item.key}
                  className="flex min-w-0 flex-col gap-2"
                >
                  {!single && (
                    <label className="flex min-h-8 items-center gap-2 text-sm pointer-coarse:min-h-11">
                      <Checkbox
                        disabled={busy || installed || !supported}
                        checked={installed || !!checked}
                        onCheckedChange={(value) => {
                          setSelected((keys) =>
                            value ? [...keys, item.key] : keys.filter((key) => key !== item.key),
                          );
                          setError(null);
                        }}
                      />
                      <span className="min-w-0 flex-1 font-medium wrap-anywhere">
                        {item.title} · {item.kind === "skill" ? gt`Skill` : item.kind.toUpperCase()}
                      </span>
                      {installed ? (
                        <span>{gt`Installed`}</span>
                      ) : target?.transport === "oauth" ? (
                        <span>{gt`Sign in`}</span>
                      ) : null}
                    </label>
                  )}
                  {!installed && (
                    <>
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-pac-sm text-pac-chart-blue hover:underline wrap-anywhere"
                      >
                        {item.url}
                      </a>
                      {detail && (checked || item.kind === "cli") && (
                        <div className="flex items-center gap-2 rounded-xl bg-foreground/5 p-3">
                          <code className="min-w-0 flex-1 select-text text-sm wrap-anywhere">
                            {detail}
                          </code>
                          {item.kind === "cli" && (
                            <CopyPillButton text={detail} compact ariaLabel={gt`Copy command`} />
                          )}
                        </div>
                      )}
                      {item.kind === "cli" && !supported && (
                        <SettingsNote>
                          {plan && "administrator" in plan && plan.administrator
                            ? gt`Ask an administrator to run this command on the computer, then refresh CLI tools.`
                            : plan
                              ? gt`Install manually in the computer’s terminal, then refresh CLI tools.`
                              : gt`See the project’s installation instructions for this computer.`}
                        </SettingsNote>
                      )}
                      {item.kind === "skill" && !supported && (
                        <SettingsNote>{gt`Update ACO to install a single skill from a GitHub folder.`}</SettingsNote>
                      )}
                      {checked && item.kind === "skill" && (
                        <>
                          <SettingsNote>{gt`Review the repository before installing. A skill can include instructions and scripts for Agents.`}</SettingsNote>
                          <label className="flex min-h-8 items-center gap-2 text-sm">
                            <Checkbox
                              disabled={busy}
                              checked={shared}
                              onCheckedChange={(value) => setShared(value === true)}
                            />
                            <T>Share with every Agent and Bot on this computer</T>
                          </label>
                        </>
                      )}
                      {checked && preset?.secret && <LocalServerSetup preset={preset} />}
                      {checked && preset?.secret && (
                        <label className="flex flex-col gap-2 text-sm">
                          {preset.secret.label}
                          <Input
                            type="password"
                            autoComplete="off"
                            disabled={busy}
                            value={secrets[item.key] ?? ""}
                            onChange={(event) => {
                              setSecrets({ ...secrets, [item.key]: event.target.value });
                              const next = { ...previews };
                              delete next[item.key];
                              setPreviews(next);
                            }}
                          />
                        </label>
                      )}
                      {checked && previews[item.key] && (
                        <ToolPreviewList preview={previews[item.key]!.preview} />
                      )}
                    </>
                  )}
                </div>
              );
            })}
            {validate.some((server) => server.preset.connect.transport === "stdio") && (
              <SettingsNote>{gt`Testing downloads and runs this command on ${{ name: computer?.label ?? "" }}. Review the source first.`}</SettingsNote>
            )}
            <InlineError error={error} />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {single && !pending.length ? gt`Close` : (gt`Cancel`)}
          </Button>
          {(!single || pending.length > 0) && (
            <Button
              disabled={busy || missing || !pending.length || !api}
              onClick={() => void submit()}
            >
              {busy && <Spinner size="sm" />}
              {validate.length
                ? gt`Run and preview tools`
                : single
                  ? gt`Install`
                  : gt`Install selected`}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
