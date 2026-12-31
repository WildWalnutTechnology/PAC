

import { trackSubmission } from "../submissionAnalytics";
import {
  PORTABILITY,
  type PacPortabilityJob,
  type PacPortabilityStatus,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { DownloadIcon, ExternalLinkIcon } from "lucide-react";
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
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { ensureLocalApi } from "~/localApi";

import { saveDownload } from "../files/downloads";
import type { PacApi } from "../api";
import { pacApiScope, usePacCachedRead } from "../cache/pacCache";
import { PAC_WEBSITE_URL } from "../website";
import { formatBytes } from "./data.logic";
import {
  backupName,
  chooseBackupZip,
  downloadBackup,
  transferredBytes,
  uploadBackup,
} from "./portabilityTransfer";
import { InlineError, PillButton, SettingsBlock, SettingsLine, SettingsNote } from "./ui";

type Confirmation =
  | { action: "export" }
  | { action: "restore"; file?: File }
  | { action: "remove" };
type Progress = { receiving: boolean; zip?: boolean; bytes: number; total: number };
// ACO stops its own HTTP endpoint while exporting. Keep only the requested
// destination in this window across reconnects. Never persist the password.
const pendingDownloads = new Map<
  string,
  { scope: string | null; handle: FileSystemFileHandle | null }
>();
type Target = {
  readonly name: string;
  readonly id: string | undefined;
  readonly disabled: boolean;
};

function ConfirmAction(props: {
  readonly target: Target;
  readonly prompt: Confirmation;
  readonly job: PacPortabilityJob | null;
  readonly close: () => void;
  readonly submit: (password: string) => void;
}) {
  const gt = useGT();
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const { target, prompt, job } = props;
  const create = prompt.action === "export";
  const remove = prompt.action === "remove";
  const file =
    prompt.action === "restore"
      ? (prompt.file?.name ?? job?.fileName)
      : remove
        ? job?.fileName
        : undefined;
  const valid =
    remove || (password.length >= 12 && password.length <= 256 && (!create || password === repeat));
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) props.close();
      }}
    >
      <AlertDialogPopup className="max-w-100">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {create
              ? gt`Export all data from ${{ computer: target.name }}`
              : remove
                ? gt`Delete this backup from ${{ computer: target.name }}?`
                : gt`Replace the data on ${{ computer: target.name }}?`}
          </AlertDialogTitle>
          {file && <bdi className="text-xs text-muted-foreground wrap-anywhere">{file}</bdi>}
          <AlertDialogDescription>
            {create
              ? gt`Save your work first. Your cloud computer will pause during backup. The time needed depends on how much data you have. The backup may contain private keys. Keep the password safe. PAC cannot recover it.`
              : remove
                ? gt`Your downloaded copies and current files will stay intact.`
                : gt`Only restore a backup you trust. ACO will restart and keep a copy of the previous data. Review external actions before resuming automation.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {!remove && (
          <div className="flex flex-col gap-4 px-6 pb-6">
            <label className="flex flex-col gap-2 text-sm">
              {gt`Backup password`}
              <Input
                type="password"
                autoComplete={create ? "new-password" : "off"}
                value={password}
                minLength={12}
                maxLength={256}
                placeholder={gt`At least 12 characters`}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            {create && (
              <label className="flex flex-col gap-2 text-sm">
                {gt`Repeat password`}
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={repeat}
                  maxLength={256}
                  onChange={(event) => setRepeat(event.target.value)}
                />
                {(repeat) && password !== repeat && (
                  <InlineError error={gt`Passwords do not match.`} />
                )}
              </label>
            )}

          </div>
        )}
        <AlertDialogFooter variant="bare">
          <AlertDialogClose render={<Button variant="outline" />}>{gt`Cancel`}</AlertDialogClose>
          <Button
            variant={create ? "default" : "destructive"}
            disabled={!valid || target.disabled}
            onClick={() => props.submit(password)}
          >
            {create
              ? gt`Export and download`
              : remove
                ? gt`Delete backup`
                : gt`Replace and restore`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

function phaseLabel(job: PacPortabilityJob, gt: ReturnType<typeof useGT>) {
  switch (job.state) {
    case "ready":
      return gt`Backup ready`;
    case "cancelled":
      return gt`Cancelled`;
    case "complete":
      return job.kind === "restore" ? gt`Restore complete` : gt`Migration complete`;
    case "failed":
      return gt`Failed`;
    case "held":
      return gt`Migration paused. Check the upgrade page before continuing.`;
    case "uploading":
      return job.bytes === job.total ? gt`Ready to restore` : gt`Upload paused`;
  }
  switch (job.phase) {
    case "checking":
      return gt`Checking backup…`;
    case "stopping":
      return gt`Pausing apps…`;
    case "apps":
      return gt`Backing up apps…`;
    case "readable":
      return gt`Exporting conversations and memories…`;
    case "packing":
      return gt`Encrypting backup…`;
    case "transferring":
      return gt`Transferring data…`;
    case "restoring":
      return gt`Restoring data…`;
    case "starting":
      return gt`Restarting ACO…`;
    default:
      return gt`Preparing…`;
  }
}

export function PortabilityBlock(props: Target & { readonly api: PacApi | null }) {
  const gt = useGT();
  const { api } = props;
  const status = usePacCachedRead<PacPortabilityStatus>({
    api,
    scope: pacApiScope(api),
    path: PORTABILITY.status,
    persist: false,
    reportRefreshErrors: true,
    timeoutMs: 15_000,
  });
  const [prompt, setPrompt] = useState<(Confirmation & { jobId: string | undefined }) | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [saved, setSaved] = useState<{
    id: string;
    name: string;
    bytes: number;
    zip: boolean;
  } | null>(null);
  const active = useRef<AbortController | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const job = status.data?.job ?? null;
  const remote = job?.kind === "source" || job?.kind === "target";
  const running = job?.state === "pending" || job?.state === "running";
  const upload = job?.state === "uploading";
  const ready = job?.state === "ready" && job.kind === "export";
  const transferred =
    job?.state === "complete" && (job.kind === "target" || job.kind === "restore");
  const scope = pacApiScope(api) ?? props.id ?? null;
  // Window focus can refresh status between mousedown and click. Keep visible
  // controls usable (job actions are ID-checked by ACO), but only confirm or
  // auto-save after the refresh has settled for the same job.
  const disabled = !api || props.disabled || busy || !!status.error;
  const waitingForStatus = disabled || status.loading;
  if (prompt && prompt.jobId !== job?.id) setPrompt(null);
  const openPrompt = (next: Confirmation) => setPrompt({ ...next, jobId: job?.id });
  const reload = useEffectEvent(status.reload);
  const retry = !!status.error && status.error.status !== 404 && status.error.status !== 403;
  const startupRetries = useRef(0);
  const offline = useRef(props.disabled);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an independent ACO service keeps running while its HTTP endpoint restarts
  useEffect(() => {
    const reconnected = offline.current && !props.disabled;
    offline.current = props.disabled;
    if (status.data?.supported || reconnected) startupRetries.current = 5;
    if (!api || status.loading || busy) return;
    if (reconnected) {
      reload();
      return;
    }
    // ACO may answer HTTP before the transfer service's local socket is ready.
    const restarting = status.data?.supported === false && startupRetries.current > 0;
    if (!restarting && !running && !retry && job?.state !== "held") return;
    const timeout = window.setTimeout(() => {
      if (restarting) startupRetries.current -= 1;
      reload();
    }, 3_000);
    return () => window.clearTimeout(timeout);
  }, [
    api,
    props.disabled,
    busy,
    retry,
    running,
    job?.state,
    status.loading,
    status.data?.supported,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a migration may have been started on the website while the app was in the background
  useEffect(() => {
    if (!api || busy || prompt) return;
    const refresh = () => {
      if (!document.hidden) reload();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [api, busy, prompt]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel only this page's file stream, not the server-side job
  useEffect(() => () => active.current?.abort(), []);

  const run = async (task: (signal: AbortSignal) => Promise<unknown>) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      await task(controller.signal);
    } catch (cause) {
      if (
        !controller.signal.aborted &&
        !(cause instanceof DOMException && cause.name === "AbortError")
      )
        setError(cause);
    }
    active.current = null;
    setBusy(false);
    setProgress(null);
    status.reload();
  };

  const submit = (password: string) => {
    if (!api || !prompt || waitingForStatus) return;
    setPrompt(null);
    void run(async (signal) => {
      if (prompt.action === "export") {
        const handle = await chooseBackupZip();
        signal.throwIfAborted();
        const started = await trackSubmission(
          api,
          "backup_export_request",
          () =>
            api.post<PacPortabilityJob>(
              PORTABILITY.status,
              { action: "export", password },
              { signal },
            ),
          (value) => value?.kind === "export" && !!value.id && value.state !== "failed",
        );
        if (started.kind === "export" && started.id) {
          pendingDownloads.set(started.id, { scope, handle });
          window.setTimeout(() => pendingDownloads.delete(started.id), 24 * 60 * 60 * 1000);
        }
      } else if (prompt.action === "remove" && job) {
        await api.post(PORTABILITY.status, { action: "remove", id: job.id }, { signal });
      } else if (prompt.action === "restore") {
        const id = prompt.file
          ? await uploadBackup(api, prompt.file, job, {
              signal,
              progress: (bytes, total) => setProgress({ receiving: false, bytes, total }),
            })
          : job?.id;
        if (id)
          await trackSubmission(api, "backup_restore_request", () =>
            api.post(
              PORTABILITY.status,
              { action: "restore", id, password, confirm: true },
              { signal },
            ),
          );
      }
    });
  };

  const download = (zip?: { handle?: FileSystemFileHandle | null }) => {
    if (!api || !job || disabled || !ready) return;
    void run(async (signal) => {
      const local = await downloadBackup(
        api,
        job,
        {
          signal,
          progress: (bytes, total) => setProgress({ receiving: true, zip: !!zip, bytes, total }),
        },
        zip,
      );
      setSaved({ id: job.id, ...local, zip: !!zip });
    });
  };
  const downloadOnReady = useEffectEvent(download);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume only this window's explicit export when the worker reports it ready
  useEffect(() => {
    if (waitingForStatus || !job || job.kind !== "export" || running) return;
    const pending = pendingDownloads.get(job.id);
    if (!pending || pending.scope !== scope) return;
    // Leave the intent available if a reconnect replaces this view before
    // the save starts. Only one mounted view can claim a given job.
    const timer = window.setTimeout(() => {
      if (pendingDownloads.get(job.id) !== pending) return;
      pendingDownloads.delete(job.id);
      if (ready) downloadOnReady({ handle: pending.handle });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [waitingForStatus, job, ready, running, scope]);
  const path =
    props.id && /^server-[A-Za-z0-9-]+$/u.test(props.id)
      ? "/computers/" + encodeURIComponent(props.id.slice(7)) + "?vps=portability"
      : "/computers";
  const completed = saved && saved.id === job?.id ? saved : null;
  const bytes = progress?.bytes ?? completed?.bytes ?? (job ? transferredBytes(job) : 0);
  const total = progress?.total ?? (completed ? undefined : job?.total);
  const title = gt`Data export and migration`;
  if (!status.data?.supported) {
    if (!status.data && !status.error && !api) return null;
    return (
      <SettingsBlock title={title} id="portability">
        <SettingsLine
          title={
            status.loading
              ? gt`Checking availability…`
              : gt`Data transfer is unavailable on this computer.`
          }
          control={
            status.loading ? (
              <Spinner size="sm" />
            ) : (
              <PillButton onClick={status.reload}>{gt`Retry`}</PillButton>
            )
          }
        />
      </SettingsBlock>
    );
  }
  return (
    <SettingsBlock title={title} id="portability">
      {!progress && (!job || transferred) && (
        <SettingsLine
          title={gt`Export all data`}
          description={gt`Download one ZIP with your encrypted files, apps, conversations, BOTS and memories, plus an offline unpacker and instructions.`}
          control={
            <PillButton disabled={disabled} onClick={() => openPrompt({ action: "export" })}>
              <DownloadIcon />
              {gt`Export and download`}
            </PillButton>
          }
        />
      )}
      {!progress && (!job || upload) && (
        <SettingsLine
          title={gt`Restore from backup`}
          description={
            upload
              ? job.fileName
              : gt`Choose a PAC backup ZIP or an .aco file to restore on this computer.`
          }
          control={
            <PillButton
              disabled={disabled}
              onClick={() => {
                if (upload && job.bytes === job.total) openPrompt({ action: "restore" });
                else picker.current?.click();
              }}
            >
              {upload
                ? job.bytes === job.total
                  ? gt`Restore`
                  : gt`Resume upload`
                : gt`Choose backup`}
            </PillButton>
          }
        />
      )}
      <input
        ref={picker}
        type="file"
        hidden
        accept=".aco,.zip"
        aria-label={gt`Choose backup`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (!file) return;
          if (file.size < 24 || !/\.(?:aco|zip)$/iu.test(file.name)) {
            setError(gt`Choose a complete PAC backup ZIP or an .aco file.`);
            return;
          }
          setError(null);
          openPrompt({ action: "restore", file });
        }}
      />
      {(progress || job) && (
        <SettingsLine
          title={
            <span role="status">
              {progress
                ? progress.receiving
                  ? gt`Downloading…`
                  : gt`Uploading…`
                : job && phaseLabel(job, gt)}
            </span>
          }
          description={
            !progress && transferred ? null : (
              <>
                {ready && !progress && <bdi>{completed?.name ?? job.fileName} · </bdi>}
                {formatBytes(bytes)}
                {total ? " / " + formatBytes(total) : ""}
                {progress && total && (
                  <progress
                    className="mt-2 block w-full"
                    aria-label={title}
                    value={bytes}
                    max={total}
                  />
                )}
              </>
            )
          }
          control={
            progress ? (
              <PillButton onClick={() => active.current?.abort()}>
                {progress.zip ? gt`Cancel` : gt`Pause`}
              </PillButton>
            ) : job && (!remote || !running) && job.state !== "held" ? (
              <>
                {ready && (
                  <PillButton disabled={disabled} onClick={() => download({})}>
                    <DownloadIcon />
                    {gt`Download ZIP`}
                  </PillButton>
                )}
                {running || upload ? (
                  <PillButton
                    tone="ghost"
                    disabled={disabled || job.phase === "starting" || job.phase === "restoring"}
                    onClick={() =>
                      api &&
                      void run((signal) =>
                        api.post(PORTABILITY.status, { action: "cancel", id: job.id }, { signal }),
                      )
                    }
                  >
                    {gt`Cancel`}
                  </PillButton>
                ) : ready ? (
                  <PillButton
                    tone="ghost"
                    disabled={disabled}
                    onClick={() => openPrompt({ action: "remove" })}
                  >{gt`Delete backup`}</PillButton>
                ) : (
                  <PillButton
                    disabled={disabled}
                    onClick={() =>
                      api &&
                      void run((signal) =>
                        api.post(PORTABILITY.status, { action: "remove", id: job.id }, { signal }),
                      )
                    }
                  >
                    {gt`Done`}
                  </PillButton>
                )}
              </>
            ) : null
          }
        />
      )}
      {ready && !progress && (
        <SettingsLine
          title={gt`Open offline`}
          description={
            <>
              {gt`Use Node.js 26 and archive.mjs to unpack the backup without a PAC account.`}
              <code
                dir="ltr"
                className="block break-all"
              >{`node archive.mjs unpack "${completed?.zip ? "backup.aco" : backupName(job)}" ./ACO`}</code>
            </>
          }
          control={
            <>
              <PillButton tone="ghost" disabled={disabled} onClick={() => download()}>
                {gt`Download .aco`}
              </PillButton>
              <PillButton
                tone="ghost"
                disabled={disabled}
                onClick={() =>
                  api &&
                  void run(() =>
                    saveDownload("archive.mjs", (signal) =>
                      api.request("GET", PORTABILITY.unpack, { signal }),
                    ),
                  )
                }
              >
                {gt`Download unpacker`}
              </PillButton>
            </>
          }
        />
      )}
      {completed && (
        <SettingsNote>{gt`Download complete. Check the backup before deleting the cloud copy.`}</SettingsNote>
      )}
      {job?.state === "complete" && job.kind === "restore" && (
        <SettingsNote>{gt`Review external actions before resuming automation.`}</SettingsNote>
      )}
      {!!job?.skipped && (
        <SettingsNote>{gt`Before removing the original data, check the export report for warnings and skipped items (${{ count: job.skipped }}).`}</SettingsNote>
      )}
      <SettingsLine
        title={gt`Migrate to a new ACO`}
        description={
          ready
            ? gt`Before another export, restore or migration, download and check this backup, then delete its cloud copy.`
            : upload
              ? gt`Finish or cancel the upload before starting another transfer.`
              : gt`Transfer between cloud computers during an upgrade without downloading a backup.`
        }
        control={
          <PillButton
            tone="ghost"
            disabled={busy || ready || upload || (!remote && running)}
            onClick={() =>
              void ensureLocalApi()
                .shell.openExternal(PAC_WEBSITE_URL + path)
                .catch(setError)
            }
          >
            <ExternalLinkIcon />
            {gt`Manage migration`}
          </PillButton>
        }
      />
      {status.error && <SettingsNote>{gt`Waiting for ACO to reconnect…`}</SettingsNote>}
      <InlineError error={error ?? (!progress && job?.error)} />
      {prompt && (
        <ConfirmAction
          target={{ ...props, disabled: waitingForStatus }}
          prompt={prompt}
          job={job}
          close={() => setPrompt(null)}
          submit={submit}
        />
      )}
    </SettingsBlock>
  );
}
