import { trackSubmission } from "../submissionAnalytics";
import {
  useSettingsSearchTarget,
  useSettingsSearchTargetId,
} from "~/components/settings/settingsLayout";
import { AuthOrchestrationOperateScope, AuthTerminalOperateScope } from "@t3tools/contracts";
import {
  MAINTENANCE,
  SYSTEM,
  type PacCleanupPreview,
  type PacExportInfo,
  type PacRestartResult,
  type PacSystemInfo,
  type PacVersions,
} from "@t3tools/pac-contracts";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useLocale } from "gt-react";
import {
  ArrowRightLeftIcon,
  ChevronRightIcon,
  CloudIcon,
  DownloadIcon,
  PencilIcon,
  PlusIcon,
  PowerIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { DiagnosticsSettingsPanel } from "~/components/settings/DiagnosticsSettings";
import { MaintenanceSettingsPanel } from "~/components/settings/SettingsPanels";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "~/state/session";

import { pacBridge } from "../account/pacAccountStore";
import { accountComputerById, useAccountDetails } from "../account/useAccountDetails";
import { isPacApiError, type PacApi } from "../api";
import { currentPacApi, usePacCachedRead } from "../cache/pacCache";
import { submitCleanup, updateForCleanup } from "../desktop/careCleanup";
import { usePacApi, usePacComputer, usePacResource } from "../usePacApi";
import {
  formatBytes,
  groupCleanup,
  selectedBytes,
  storageUse,
  systemSpec,
  uptimeDays,
} from "./data.logic";
import type { PacSettingsPageProps } from "./index";
import { PortabilityBlock } from "./MyPacPortability";
import { SnapshotsBlock } from "./MyPacSnapshots";
import { pacPagePath } from "../pages.logic";
import { SystemVersionBlock } from "./MyPacSystemVersion";
import {
  CollapsibleSettingsBlock,
  InlineError,
  MiniBadge,
  PillButton,
  ScopeTag,
  SettingsBlock,
  SettingsLine,
  SettingsPageBody,
  StatusText,
} from "./ui";
import { useBridgeComputer } from "./useBridgeComputer";
import { ComputerPicker } from "./SettingsNav";
import { SettingsGroup, SettingsLink, SettingsTile } from "./PhoneSettingsRows";
import { DesktopGlyph } from "../desktop/glyphs";
import { usePacCompact } from "../shell/pacPhone";

export default function MyPacPage({ rest, embedded }: PacSettingsPageProps) {
  const gt = useGT();
  const phone = usePacCompact();
  const target = useSettingsSearchTargetId();
  const navigate = useNavigate();
  const { computer } = usePacComputer();
  const canOperate = useEnvironmentScope(
    computer?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const computerApi = usePacApi();
  const terminal = useEnvironmentScope(computer?.environmentId ?? null, AuthTerminalOperateScope);
  const readOnly = useEnvironmentScopeDenied(
    computer?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const online = computer?.status === "online";
  const system = usePacResource<PacSystemInfo>(SYSTEM.info);
  const bridgeComputer = useBridgeComputer();
  const { details } = useAccountDetails();
  const accountComputer = accountComputerById(details, bridgeComputer?.id);
  const info = system.data;
  const spec = info ? systemSpec(info) : null;
  const backupsTarget = useSettingsSearchTarget<HTMLDivElement>("backups");
  const storage = info ? storageUse(info.disk) : null;

  if (phone && !embedded && !rest && (!target || target === "switch-computer")) {
    return (
      <PhoneCloudOverview
        info={info ?? null}
        region={accountComputer?.regionName}
        canTransfer={terminal && canOperate}
      />
    );
  }

  return (
    <SettingsPageBody
      title={gt({ context: "PAC settings section: state and storage of a computer" })`Overview`}
      hideHeading={embedded === true}
      tag={<ScopeTag scope="computer" computer={computer} />}
    >
      <div className="flex flex-wrap items-center gap-4 rounded-pac-card border border-foreground/10 bg-card px-5 py-4">
        <div className="flex min-w-0 flex-1 basis-72 flex-col gap-2 wrap-anywhere">
          {bridgeComputer ? (
            <ComputerName computerId={bridgeComputer.id} label={bridgeComputer.label} />
          ) : (
            <span className="text-lg font-semibold leading-6 text-foreground">
              {computer?.label}
            </span>
          )}
          {spec ? (
            <div className="flex flex-wrap items-center gap-1.5 [&>span]:max-w-full">
              <MiniBadge>{gt`${{ cores: spec.cores }} cores`}</MiniBadge>
              <MiniBadge>
                {formatBytes(spec.memoryBytes)} {gt`memory`}
              </MiniBadge>
              {spec.diskBytes !== null ? (
                <MiniBadge>
                  {formatBytes(spec.diskBytes)} {gt`storage`}
                </MiniBadge>
              ) : null}
              {accountComputer?.regionName ? (
                <MiniBadge>{accountComputer.regionName}</MiniBadge>
              ) : null}
              {info ? <MiniBadge>{info.os.name}</MiniBadge> : null}
            </div>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 @max-[36rem]:w-full @min-[36rem]:flex-col @min-[36rem]:items-end">
          {info && online ? (
            <StatusText tone="ok">
              {info.uptimeSeconds < 86_400
                ? gt`Running · less than a day`
                : gt`Running · up ${plural({ days: uptimeDays(info.uptimeSeconds) }, { one: part`${{ days: uptimeDays(info.uptimeSeconds) }} day`, other: part`${{ days: uptimeDays(info.uptimeSeconds) }} days` })}`}
            </StatusText>
          ) : null}
          {!embedded ? (
            <PillButton onClick={() => void navigate({ to: pacPagePath("settings", "updates") })}>
              <T>Software update</T>
            </PillButton>
          ) : null}
        </div>
      </div>

      {embedded ? <SystemVersionBlock /> : null}

      <SettingsBlock id="storage" title={gt`Storage`}>
        {storage ? (
          <div className="flex flex-col gap-2.5 border-b border-foreground/6 py-3.5">
            <div className="flex items-center justify-between text-sm font-medium text-foreground">
              <span>
                {gt`${{ used: formatBytes(storage.usedBytes) }} used of ${{ total: formatBytes(storage.totalBytes) }}`}
              </span>
              <span className="font-mono text-xs text-muted-foreground">{storage.percent}%</span>
            </div>
            <div
              role="meter"
              aria-label={gt`Storage`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={storage.percent}
              className="h-1.5 overflow-hidden rounded-full bg-foreground/10"
            >
              <div
                className="h-full rounded-full bg-foreground"
                style={{ width: `${storage.percent}%` }}
              />
            </div>
          </div>
        ) : null}
        <CleanupLine key={computer?.environmentId} disabled={!online || !canOperate} />
      </SettingsBlock>

      {computer && !computer.isLocal && terminal && canOperate && (
        <PortabilityBlock
          key={computer.environmentId}
          api={computerApi}
          id={bridgeComputer?.id}
          name={computer.label}
          disabled={!online}
        />
      )}
      <div id="backups" ref={backupsTarget} tabIndex={-1} className="flex flex-col gap-6">
        {bridgeComputer ? (
          <SnapshotsBlock computerId={bridgeComputer.id} computerName={bridgeComputer.label} />
        ) : null}
        <SettingsBlock title={gt`Backups and exports`}>
          <HomeFolderExport disabled={!online || !canOperate} />
          <SettingsLine
            title={gt`Session history`}
            description={gt`Export conversations from this computer as Markdown and JSON in Data & privacy.`}
            control={
              <PillButton
                onClick={() =>
                  void navigate({
                    to: pacPagePath("settings", "privacy"),
                    hash: "export-sessions",
                    hashScrollIntoView: false,
                  })
                }
              >
                <T>Go to session export</T>
              </PillButton>
            }
          />
        </SettingsBlock>
      </div>

      <SettingsBlock title={gt`Maintenance`}>
        <CollapsibleSettingsBlock
          title={gt`Background activity`}
          description={gt`Logs, artifacts, restart resume, wake lock and background Git fetch.`}
          forceOpen={rest === "maintenance"}
        >
          <MaintenanceSettingsPanel />
        </CollapsibleSettingsBlock>
        <CollapsibleSettingsBlock
          title={gt`Diagnostics & telemetry`}
          description={gt`OpenTelemetry export and runtime diagnostic settings.`}
          forceOpen={rest === "diagnostics"}
        >
          <DiagnosticsSettingsPanel />
        </CollapsibleSettingsBlock>
        <SettingsLine
          id="restart-service"
          title={gt`ACO service`}
          description={
            readOnly
              ? gt`You need permission to operate this computer to restart the service.`
              : gt`Restarting briefly disconnects this computer and interrupts running Agent tasks. Save your work first.`
          }
          control={
            <RestartButton
              computer={computer?.label ?? gt`This computer`}
              disabled={!online || !canOperate}
            />
          }
        />
      </SettingsBlock>
    </SettingsPageBody>
  );
}

function PhoneCloudOverview({
  info,
  canTransfer,
  region,
}: {
  readonly info: PacSystemInfo | null;
  readonly canTransfer: boolean;
  readonly region?: string | null | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { computer, computers } = usePacComputer();
  const versions = usePacResource<PacVersions>(MAINTENANCE.versions);
  const version = versions.data?.runtime ?? versions.data?.t3;
  const spec = info ? systemSpec(info) : null;
  const storage = info ? storageUse(info.disk) : null;
  const open = (path: string, hash = "") =>
    void navigate({ to: pacPagePath("settings", path), hash, hashScrollIntoView: false });
  return (
    <SettingsPageBody title={gt`My cloud computer`}>
      {computer && (
        <SettingsGroup>
          <button
            type="button"
            className="flex w-full flex-col gap-4 p-4.25 text-start"
            onClick={() => open("my-pac/manage")}
          >
            <span className="flex w-full items-center gap-3">
              <DesktopGlyph appId="pac.agent" kind="app" size={54} />
              <span className="min-w-0 flex-1">
                <strong className="block truncate text-xl leading-7 font-semibold">
                  {computer.label}
                </strong>
                <span className="mt-1.5 block truncate text-sm text-muted-foreground">
                  {[info?.os.name ?? computer.platform, region].filter(Boolean).join(" · ")}
                </span>
              </span>
              <span
                className="self-start rounded-full bg-foreground/5 px-2.5 py-1 text-xs text-muted-foreground data-[online=true]:bg-pac-ok/10 data-[online=true]:text-pac-ok"
                data-online={computer.status === "online"}
              >
                {computer.status === "online"
                  ? gt`Online`
                  : computer.status === "connecting"
                    ? gt`Connecting`
                    : gt`Offline`}
              </span>
            </span>
            {spec && (
              <span className="flex w-full flex-wrap gap-x-5 gap-y-1 border-t border-foreground/8 pt-3.5 text-sm text-muted-foreground">
                <span>{gt`${{ cores: spec.cores }} cores`} CPU</span>
                <span>
                  {formatBytes(spec.memoryBytes)} {gt`memory`}
                </span>
                {spec.diskBytes !== null && (
                  <span>
                    {formatBytes(spec.diskBytes)} {gt`storage`}
                  </span>
                )}
              </span>
            )}
          </button>
        </SettingsGroup>
      )}
      <SettingsGroup title={gt`System & connection`}>
        <SettingsLink
          label={gt`System version`}
          icon={<SettingsTile icon={CloudIcon} tone="cloud" />}
          value={version ? "ACO " + version : null}
          onClick={() => open("updates")}
        />
        <SettingsLink
          label={gt`Network management`}
          icon={<DesktopGlyph appId="pac.network" kind="network" size={30} />}
          onClick={() => open("network")}
        />
        <SettingsLink
          label={gt`Hardware`}
          icon={<DesktopGlyph appId="pac.system" kind="system" size={30} />}
          onClick={() => open("hardware")}
        />
      </SettingsGroup>
      {storage && (
        <SettingsGroup>
          <button
            type="button"
            className="grid w-full gap-4 p-4.25 text-start"
            onClick={() => open("my-pac/manage", "storage")}
          >
            <span className="flex flex-wrap items-center justify-between gap-2">
              <strong className="text-base font-semibold">{gt`Storage`}</strong>
              <span className="text-sm text-muted-foreground">
                {formatBytes(storage.usedBytes)} / {formatBytes(storage.totalBytes)}
              </span>
            </span>
            <span className="h-3.5 overflow-clip rounded-md bg-foreground/5">
              <span
                className="block h-full rounded-md bg-pac-running-blue"
                style={{ width: storage.percent + "%" }}
              />
            </span>
          </button>
        </SettingsGroup>
      )}
      <SettingsGroup>
        {computer && !computer.isLocal && canTransfer && (
          <SettingsLink
            icon={<SettingsTile icon={DownloadIcon} tone="blue" />}
            label={gt`Data export and migration`}
            onClick={() => open("my-pac/manage", "portability")}
          />
        )}
        <ComputerPicker
          computer={computer}
          computers={computers}
          phoneRow={
            <>
              <ArrowRightLeftIcon size={22} className="mx-1 text-pac-running-blue" />
              <span className="min-w-0 flex-1 text-start">{gt`Switch cloud computer`}</span>
              <ChevronRightIcon size={15} aria-hidden className="text-muted-foreground" />
            </>
          }
        />
        {computer && (
          <SettingsLink
            label={gt`Power options`}
            icon={<PowerIcon size={22} className="mx-1 text-destructive" />}
            onClick={() => open("my-pac/manage", "restart-service")}
          />
        )}
      </SettingsGroup>
    </SettingsPageBody>
  );
}

/** The computer's name in the account, renamed in place (pencil). */
function ComputerName(props: { readonly computerId: string; readonly label: string }) {
  const gt = useGT();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const bridge = pacBridge();
  const label = draft?.trim() ?? "";
  const canSave = !saving && label.length > 0 && label !== props.label && bridge !== null;
  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      await bridge.renameComputer(props.computerId, label);
      setDraft(null);
    } catch (cause) {
      setError(cause);
    }
    setSaving(false);
  };
  if (draft !== null) {
    return (
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            autoFocus
            size="lg"
            className="min-w-[min(100%,11rem)] flex-1"
            aria-label={gt`Computer name`}
            value={draft}
            maxLength={40}
            readOnly={saving}
            onChange={(event) => {
              setDraft(event.target.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229 || saving) return;
              if (event.key === "Enter") {
                event.preventDefault();
                void save();
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setDraft(null);
              }
            }}
          />
          <div className="flex items-center gap-1">
            <PillButton tone="primary" disabled={!canSave} onClick={() => void save()}>
              {saving && <Spinner size="sm" />}
              <T>Save</T>
            </PillButton>
            <PillButton tone="ghost" disabled={saving} onClick={() => setDraft(null)}>
              <T>Cancel</T>
            </PillButton>
          </div>
        </div>
        <InlineError error={error} />
      </div>
    );
  }
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="min-w-0 text-lg font-semibold leading-6 text-foreground">{props.label}</span>
      <button
        type="button"
        aria-label={gt`Rename`}
        className="flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset pointer-coarse:size-11"
        onClick={() => {
          setError(null);
          setDraft(props.label);
        }}
      >
        <PencilIcon className="size-4" />
      </button>
    </span>
  );
}

function RestartButton(props: { readonly computer: string; readonly disabled: boolean }) {
  const gt = useGT();
  const api = usePacApi();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets "Restarting…" button label after the runtime finishes restarting.
  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => setDone(false), 12_000);
    return () => window.clearTimeout(timer);
  }, [done]);
  const restart = async () => {
    if (api === null || props.disabled || busy || done) return;
    setBusy(true);
    setError(null);
    try {
      await trackSubmission(
        api,
        "computer_restart_request",
        () => api.post<PacRestartResult>(MAINTENANCE.restart, {}),
        (reply) => reply?.status === "restarting",
      );
      setDone(true);
      setConfirming(false);
    } catch (cause) {
      setError(
        isPacApiError(cause) && cause.code === "not_a_service"
          ? gt`ACO is not running as a service on this computer. Restart it from the app or terminal that started it.`
          : cause,
      );
    }
    setBusy(false);
  };
  return (
    <>
      <PillButton
        tone="danger"
        disabled={api === null || done || busy || props.disabled}
        onClick={() => {
          setError(null);
          setConfirming(true);
        }}
      >
        {done ? <T>Restarting…</T> : <T>Restart service</T>}
      </PillButton>
      <AlertDialog open={confirming} onOpenChange={(open) => !busy && setConfirming(open)}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {gt`Restart the ACO service on ${{ computer: props.computer }}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                The connection will drop briefly. Active Agent tasks and unfinished home folder
                exports may stop. Saved files and projects stay on this computer.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="px-6">
            <InlineError error={error} />
          </div>
          <AlertDialogFooter>
            <AlertDialogClose disabled={busy} render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              disabled={busy || api === null || props.disabled}
              onClick={() => void restart()}
            >
              {busy ? <Spinner size="sm" /> : null}
              {gt`Restart`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

/** 产物与日志 · 清理: shows what would go, removes exactly that. */
function CleanupLine(props: { readonly disabled: boolean }) {
  const gt = useGT();
  const api = usePacApi();
  const preview = usePacCachedRead<PacCleanupPreview>({
    api,
    scope: null,
    path: MAINTENANCE.cleanup,
    reportRefreshErrors: true,
    timeoutMs: 120_000,
  });
  const [selection, setSelection] = useState<{ api: PacApi; preview: PacCleanupPreview } | null>(
    null,
  );
  if (selection && api !== selection.api) setSelection(null);
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [freed, setFreed] = useState<number | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const needsUpdate = !!preview.data && preview.data.snapshotBound !== true;
  const items = selection?.preview.items ?? [];
  const chosen = selected ?? new Set(items.map((item) => item.id));
  const categoryLabel = {
    cache: gt`Caches`,
    build: gt`Build output`,
    logs: gt`Logs`,
  } as const;

  const run = async () => {
    if (!api || !selection || selection.api !== api || props.disabled || busy || !chosen.size)
      return;
    setBusy(true);
    setError(null);
    const picked = new Map(
      items.filter((item) => chosen.has(item.id)).map((item) => [item.id, item.label]),
    );
    const result = await submitCleanup(api, selection.preview, picked);
    setBusy(false);
    if (currentPacApi(api) !== api) return;
    setFreed(result.total);
    setError(result.failures.join("\n") || null);
    setSelection(null);
    setSelected(null);
    preview.reload();
  };
  return (
    <>
      <SettingsLine
        id="manual-cleanup"
        title={gt`Build output and logs`}
        description={
          !preview.loading && !preview.error && preview.data
            ? needsUpdate
              ? updateForCleanup()
              : freed !== null
                ? gt`Freed ${{ size: formatBytes(freed) }}. ${{ left: formatBytes(preview.data.totalBytes) }} left to clean.`
                : gt`Build caches, tool caches and old runtime logs, ${{ size: formatBytes(preview.data.totalBytes) }} in all.`
            : preview.error
              ? preview.error.message
              : gt`Measuring…`
        }
        control={
          <PillButton
            disabled={
              props.disabled ||
              !api ||
              preview.loading ||
              (!preview.error && (needsUpdate || !preview.data?.items.length))
            }
            onClick={() => {
              if (preview.error) {
                preview.reload();
                return;
              }
              if (api && preview.data?.snapshotBound) {
                setSelected(null);
                setSelection({ api, preview: preview.data });
              }
            }}
          >
            {preview.error ? gt`Retry` : gt`Review cleanup items`}
          </PillButton>
        }
      />
      <InlineError error={error} />
      <AlertDialog
        open={selection !== null && selection.api === api}
        onOpenChange={(next) => {
          if (!next && !busy) setSelection(null);
        }}
      >
        <AlertDialogPopup initialFocus={cancel} className="max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Clean up this computer</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              {gt`These are removed. Project files are never touched. ${{ size: formatBytes(selectedBytes(items, chosen)) }} selected.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex max-h-80 flex-col gap-3 overflow-y-auto px-6">
            {groupCleanup(items).map((group) => (
              <div key={group.category} className="flex flex-col gap-1">
                <div className="flex justify-between text-xs font-medium text-muted-foreground">
                  <span>{categoryLabel[group.category]}</span>
                  <span>{formatBytes(group.bytes)}</span>
                </div>
                {group.items.map((item) => (
                  <label key={item.id} className="flex items-center gap-2.5 py-1 text-sm">
                    <Checkbox
                      disabled={busy}
                      checked={chosen.has(item.id)}
                      onCheckedChange={(checked) => {
                        const next = new Set(chosen);
                        if (checked) next.add(item.id);
                        else next.delete(item.id);
                        setSelected(next);
                      }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-foreground">{item.label}</span>
                      <span className="block truncate font-mono text-xs text-muted-foreground">
                        {item.path}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">
                      {formatBytes(item.bytes)}
                    </span>
                  </label>
                ))}
              </div>
            ))}
          </div>
          <AlertDialogFooter variant="bare">
            <AlertDialogClose disabled={busy} render={<Button ref={cancel} variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive-outline"
              data-pac-cleanup-action=""
              disabled={busy || props.disabled || api === null || chosen.size === 0}
              onClick={() => void run()}
            >
              {busy ? <Spinner size="sm" /> : null}
              <T>Remove</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

function HomeFolderExport(props: { readonly disabled: boolean }) {
  const gt = useGT();
  const locale = useLocale();
  const api = usePacApi();
  const exports = usePacResource<{ exports: PacExportInfo[] }>(MAINTENANCE.exports, {
    reportRefreshErrors: true,
  });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const list = exports.data?.exports ?? [];
  const running = list.some((item) => item.status === "running");
  const canStart =
    api !== null &&
    !props.disabled &&
    !busy &&
    !running &&
    !exports.loading &&
    !!exports.data &&
    !exports.error;
  const refresh = useEffectEvent(exports.reload);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follow the current computer's archive until its download is ready
  useEffect(() => {
    if (!api || !running || exports.loading || exports.error) return;
    const timer = window.setTimeout(() => refresh(), 4_000);
    return () => window.clearTimeout(timer);
  }, [api, running, exports.loading, exports.error]);

  const start = async () => {
    if (!canStart) return;
    setBusy(true);
    setError(null);
    try {
      await api.post<PacExportInfo>(MAINTENANCE.exports, {});
      exports.reload();
    } catch (cause) {
      setError(cause);
    }
    setBusy(false);
  };
  const download = async (item: PacExportInfo) => {
    if (api === null) return;
    try {
      const blob = await api.download(MAINTENANCE.exportDownload(item.id));
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = item.fileName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (cause) {
      setError(cause);
    }
  };

  return (
    <>
      <SettingsLine
        title={gt`Home folder`}
        description={gt`Creates a downloadable archive on this computer. It skips caches and previous exports but can contain private files and keys. Keep it safe.`}
        control={
          <PillButton tone="ghost" disabled={!canStart} onClick={() => void start()}>
            {busy || running ? <Spinner size="sm" /> : <PlusIcon />}
            <T>Export home folder</T>
          </PillButton>
        }
      />
      {exports.error ? (
        <SettingsLine
          title={gt`Couldn't load home folder backups.`}
          control={
            <PillButton
              disabled={api === null || exports.loading}
              onClick={exports.reload}
            >{gt`Retry`}</PillButton>
          }
        />
      ) : null}
      {list.map((item) => (
        <SettingsLine
          key={item.id}
          title={new Date(item.createdAt).toLocaleString(locale)}
          description={
            item.status === "failed"
              ? (item.error ?? gt`Failed`)
              : item.status === "running"
                ? gt`Exporting · ${{ size: formatBytes(item.bytes) }} so far`
                : `${item.fileName} · ${formatBytes(item.bytes)}`
          }
          control={
            item.status === "done" ? (
              <PillButton tone="ghost" disabled={api === null} onClick={() => void download(item)}>
                <DownloadIcon />
                <T>Download</T>
              </PillButton>
            ) : item.status === "running" && !exports.error ? (
              <PillButton
                tone="ghost"
                disabled={api === null || exports.loading}
                onClick={exports.reload}
              >
                <T>Refresh</T>
              </PillButton>
            ) : null
          }
        />
      ))}
      <InlineError error={error} />
    </>
  );
}
