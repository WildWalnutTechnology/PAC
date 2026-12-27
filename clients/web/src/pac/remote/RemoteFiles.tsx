import { appUsage } from "../analytics";
import {
  COMPUTER_LINK,
  type PacDeviceDirectoryEntry,
  type PacLinkedDevice,
} from "@t3tools/pac-contracts";
import { useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, RotateCwIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";

import type { PacApi, PacProgress } from "../api";
import { currentPacApi, pacApiScope } from "../cache/pacCache";
import { formatBytes } from "../settings/data.logic";
import { PillButton } from "../settings/ui";
import { PacDeviceFolderBrowser } from "../workspace/DeviceFolderBrowser";
import { pacLinkPath } from "../workspace/computerLink.logic";
import {
  devicePath,
  downloadDeviceFile,
  isUploadCancelError,
  sameUploadContents,
  transferPercent,
  transferRate,
  uploadDeviceFile,
  type Transfer,
  type UploadCheckpoint,
  type UploadProgress,
  type UploadSource,
} from "./remoteFiles.logic";

const PROGRESS_PAINT_MS = 200;

interface SavedUploadRecovery {
  readonly uploadId: string;
  readonly file: UploadSource;
  readonly checkpoint: UploadCheckpoint | null;
  readonly directory: string | undefined;
}

function newUploadId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/** Transfers to Downloads by default, or a folder explicitly chosen on the device. */
export function useRemoteTransfers(
  api: PacApi,
  device: Pick<PacLinkedDevice, "slug" | "id" | "os">,
) {
  const gt = useGT();
  const target = { slug: device.slug, deviceId: device.id };
  const filesPath = pacLinkPath(COMPUTER_LINK.boundFiles, target);
  const [owner, setOwner] = useState({ api, filesPath });
  const [transfers, setTransfers] = useState<readonly Transfer[]>([]);
  if (owner.api !== api || owner.filesPath !== filesPath) {
    setOwner({ api, filesPath });
    setTransfers([]);
  }
  const lifecycle = useRef<{ owner: typeof owner; signal: AbortSignal } | null>(null);
  const activeSignal = () =>
    lifecycle.current?.owner === owner ? lifecycle.current.signal : AbortSignal.abort();
  const running = useRef(new Map<number, AbortController>());
  const recoveries = useRef(new Map<number, SavedUploadRecovery>());
  const lastId = useRef(0);
  const downloadsDir = useRef<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a connection and a registration own their transfers, recovery handles and Downloads path
  useEffect(() => {
    const scope = new AbortController();
    lifecycle.current = { owner, signal: scope.signal };
    const controllers = running.current;
    const saved = recoveries.current;
    downloadsDir.current = null;
    return () => {
      scope.abort();
      for (const controller of controllers.values()) controller.abort();
      saved.clear();
    };
  }, [owner]);

  const patch = (id: number, change: Partial<Transfer>) => {
    if (activeSignal().aborted) return;
    setTransfers((list) =>
      list.map((entry) => (entry.id === id ? { ...entry, ...change } : entry)),
    );
  };

  const runUploadEntry = async (
    id: number,
    uploadId: string,
    file: UploadSource,
    directory: string | undefined,
    initialResume: UploadCheckpoint | null,
    batchSignal: AbortSignal,
  ): Promise<string | null> => {
    if (batchSignal.aborted || activeSignal().aborted) return null;
    if (currentPacApi(api) !== api) {
      patch(id, { state: "failed", error: gt`Not connected`, resumable: false });
      return null;
    }
    if (
      !file.name ||
      file.name === "." ||
      file.name === ".." ||
      file.name.includes("/") ||
      (device.os === "windows" && /[\\:]/u.test(file.name))
    ) {
      patch(id, { state: "failed", error: gt`Invalid file name.`, resumable: false });
      return null;
    }
    const controller = new AbortController();
    const onScopeAbort = () => controller.abort();
    batchSignal.addEventListener("abort", onScopeAbort, { once: true });
    running.current.set(id, controller);
    let latestCheckpoint: UploadCheckpoint | null = initialResume;
    const started = Date.now();
    let painted = 0;
    let uploaded: string | null = null;

    try {
      const path = await (async () => {
        if (controller.signal.aborted) {
          throw new Error("The upload was cancelled.");
        }
        const checkCurrent = () => {
          if (currentPacApi(api) !== api) throw new Error(gt`Not connected`);
        };
        let targetDir = directory ?? downloadsDir.current;
        if (targetDir === null) {
          const result = await api.get<{ path: string }>(
            pacLinkPath(COMPUTER_LINK.boundDownloadsDir, target),
            {
              signal: controller.signal,
            },
          );
          controller.signal.throwIfAborted();
          checkCurrent();
          targetDir = result.path;
          downloadsDir.current = targetDir;
        }
        // Explicit folders come from an SFTP listing. Its paths, including /C:/… on
        // Windows, use forward slashes for the server's parent and conflict checks.
        const folder = device.os === "windows" ? targetDir.replaceAll("\\", "/") : targetDir;
        return uploadDeviceFile({
          api,
          filesPath,
          uploadId,
          checkCurrent,
          initialPath:
            directory === undefined
              ? devicePath(targetDir, file.name, device.os)
              : `${folder.replace(/\/$/u, "")}/${file.name}`,
          file,
          resume: initialResume,
          signal: controller.signal,
          onCheckpoint: (checkpoint) => {
            latestCheckpoint = checkpoint;
          },
          onProgress: ({ loaded, total, sending }: UploadProgress) => {
            const at = Date.now();
            if (loaded < total && at - painted < PROGRESS_PAINT_MS) return;
            painted = at;
            patch(id, {
              loaded,
              sending,
              total,
              rate: transferRate(loaded, started, at),
            });
          },
        });
      })();
      uploaded = path;
      recoveries.current.delete(id);
      patch(id, {
        state: "done",
        loaded: file.size,
        sending: 0,
        path,
        error: null,
        resumable: false,
      });
    } catch (error) {
      if (isUploadCancelError(error)) {
        recoveries.current.delete(id);
        if (error.outcome === "cancelled") {
          patch(id, { state: "cancelled", sending: 0, error: null, resumable: false });
        } else {
          const message =
            error.outcome === "maybe-committed"
              ? gt`The upload may have already finished on the device before cancellation.`
              : error.outcome === "unconfirmed-first-chunk"
                ? gt`Upload stopped, but could not confirm whether the first chunk was removed on the device.`
                : gt`Upload stopped, but the partial file on the device could not be removed.`;
          patch(id, { state: "failed", sending: 0, error: message, resumable: false });
        }
      } else if (controller.signal.aborted) {
        recoveries.current.delete(id);
        patch(id, { state: "cancelled", sending: 0, error: null, resumable: false });
      } else {
        if (!file.ephemeral)
          recoveries.current.set(id, { uploadId, file, directory, checkpoint: latestCheckpoint });
        patch(id, {
          state: "failed",
          sending: 0,
          loaded: latestCheckpoint?.offset ?? 0,
          resumable: !file.ephemeral,
          error: error instanceof Error && error.message ? error.message : null,
        });
      }
    }
    batchSignal.removeEventListener("abort", onScopeAbort);
    running.current.delete(id);
    return uploaded;
  };

  const trackDownload = async (
    name: string,
    work: (
      signal: AbortSignal,
      progress: (progress: PacProgress) => void,
    ) => Promise<string | null>,
  ) => {
    const scopeSignal = activeSignal();
    if (scopeSignal.aborted) return;
    lastId.current += 1;
    const id = lastId.current;
    const controller = new AbortController();
    const onScopeAbort = () => controller.abort();
    scopeSignal.addEventListener("abort", onScopeAbort, { once: true });
    running.current.set(id, controller);
    const started = Date.now();
    let painted = 0;
    setTransfers((list) => [
      ...list,
      {
        id,
        direction: "download",
        name,
        loaded: 0,
        total: null,
        rate: 0,
        state: "running",
        path: null,
        error: null,
      },
    ]);
    try {
      const path = await work(controller.signal, ({ loaded, total: size }) => {
        const at = Date.now();
        if (at - painted < PROGRESS_PAINT_MS) return;
        painted = at;
        patch(id, { loaded, total: size ?? null, rate: transferRate(loaded, started, at) });
      });
      patch(id, { state: "done", path });
    } catch (error) {
      patch(
        id,
        controller.signal.aborted
          ? { state: "cancelled" }
          : {
              state: "failed",
              error: error instanceof Error && error.message ? error.message : null,
            },
      );
    }
    scopeSignal.removeEventListener("abort", onScopeAbort);
    running.current.delete(id);
  };

  /** With `copy`, resolves true once the files are also on this computer's clipboard. */
  const downloadMany = async (
    entries: readonly Pick<PacDeviceDirectoryEntry, "name" | "path">[],
    copy = false,
    prepareFolder?: () => Promise<string | null>,
  ): Promise<boolean> => {
    if (prepareFolder) entries = [{ name: "PAC Files.zip", path: "" }];
    const scope = activeSignal();
    if (scope.aborted || !entries.length) return false;
    appUsage(pacApiScope(api)).action("remote_download_requested");
    const current = () => !scope.aborted && currentPacApi(api) === api;
    const save = window.desktopBridge?.pac?.remoteDownload;
    // Ask in the activation that selected the entire batch, before the first network await.
    const grant =
      save && current()
        ? save({
            action: "begin",
            ...(prepareFolder && window.desktopBridge?.pac?.remoteScreen?.supportsFolderPaste
              ? { kind: "folders" as const }
              : {}),
            deviceId: device.id,
            names: entries.map((entry) => entry.name),
          }).catch(() => null)
        : null;
    let copied = false;
    const runBatch = async () => {
      let ticket: string | null = null;
      for (const [index, entry] of entries.entries()) {
        if (scope.aborted) break;
        await trackDownload(entry.name, async (signal, progress) => {
          if (!current()) throw new Error(gt`Not connected`);
          const failure = gt`The transfer failed.`;
          if (save) {
            ticket = await grant;
            if (!ticket) throw new Error(failure);
            if (signal.aborted) await save({ action: "skip", ticket, index }).catch(() => null);
          }
          signal.throwIfAborted();
          const path = prepareFolder ? await prepareFolder() : entry.path;
          signal.throwIfAborted();
          if (!current() || !path) throw new Error(failure);
          const saved = await downloadDeviceFile({
            api,
            filesPath,
            path,
            signal,
            progress,
            current,
            failure,
            ...(save && ticket ? { desktop: { save, ticket, index } } : {}),
          });
          if (typeof saved === "string") return "Downloads/" + saved;
          signal.throwIfAborted();
          saveBlob(saved, entry.name);
          return null;
        });
        if ((save && !ticket) || !current()) break;
      }
    };
    await runBatch().finally(async () => {
      const issued = await grant;
      if (!save || !issued) return;
      const ended = await save({
        action: "end",
        ticket: issued,
        ...(copy &&
        current() &&
        (!prepareFolder || window.desktopBridge?.pac?.remoteScreen?.supportsFolderPaste)
          ? { copy }
          : {}),
      }).catch(() => null);
      copied = ended === "copied";
    });
    return copied;
  };

  return {
    transfers,
    /** The paths on the device of the files that arrived, in order. */
    async upload(files: readonly UploadSource[], directory?: string) {
      const batchSignal = activeSignal();
      if (!batchSignal.aborted && files.length)
        appUsage(pacApiScope(api)).action("remote_upload_requested");
      const paths: string[] = [];
      for (const file of files) {
        if (batchSignal.aborted) break;
        // A retry button or another drop can consume the recovery while comparing files.
        let match: [number, SavedUploadRecovery] | null = null;
        const candidates = Array.from(recoveries.current).filter(
          ([, saved]) =>
            !file.ephemeral &&
            saved.directory === directory &&
            saved.file.name === file.name &&
            saved.file.size === file.size,
        );
        for (const [savedId, saved] of candidates) {
          if (
            (await sameUploadContents(saved.file, file, batchSignal)) &&
            recoveries.current.get(savedId) === saved
          ) {
            match = [savedId, saved];
            break;
          }
        }
        if (batchSignal.aborted) break;
        if (match) {
          const [resumeId, saved] = match;
          recoveries.current.delete(resumeId);
          patch(resumeId, {
            state: "running",
            loaded: saved.checkpoint?.offset ?? 0,
            sending: 0,
            rate: 0,
            error: null,
            resumable: false,
          });
          const path = await runUploadEntry(
            resumeId,
            saved.uploadId,
            file,
            directory,
            saved.checkpoint,
            batchSignal,
          );
          if (path !== null) paths.push(path);
          continue;
        }
        lastId.current += 1;
        const id = lastId.current;
        setTransfers((list) => [
          ...list,
          {
            id,
            direction: "upload",
            name: file.name,
            loaded: 0,
            sending: 0,
            total: file.size,
            rate: 0,
            state: "running",
            path: null,
            error: null,
            resumable: false,
          },
        ]);
        const path = await runUploadEntry(id, newUploadId(), file, directory, null, batchSignal);
        if (path !== null) paths.push(path);
      }
      return paths;
    },
    async retry(id: number) {
      const batchSignal = activeSignal();
      if (batchSignal.aborted) return;
      const saved = recoveries.current.get(id);
      if (!saved) return;
      recoveries.current.delete(id);
      patch(id, {
        state: "running",
        loaded: saved.checkpoint?.offset ?? 0,
        sending: 0,
        rate: 0,
        error: null,
        resumable: false,
      });
      await runUploadEntry(
        id,
        saved.uploadId,
        saved.file,
        saved.directory,
        saved.checkpoint,
        batchSignal,
      );
    },
    downloadMany,
    download(entry: Pick<PacDeviceDirectoryEntry, "name" | "path">) {
      return downloadMany([entry]);
    },
    cancel(id: number) {
      running.current.get(id)?.abort();
    },
    dismiss(id: number) {
      recoveries.current.delete(id);
      setTransfers((list) => list.filter((entry) => entry.id !== id));
    },
    /** For a transfer row's status line. */
    describe(transfer: Transfer): string {
      const percent = transferPercent(transfer);
      switch (transfer.state) {
        case "running":
          if (
            transfer.direction === "upload" &&
            transfer.loaded === 0 &&
            (transfer.sending ?? 0) > 0 &&
            transfer.total !== null &&
            transfer.total > 0
          ) {
            return gt`${{ percent: percent ?? 0 }}% · sending ${{ bytes: formatBytes(transfer.sending ?? 0) }}`;
          }
          return percent === null
            ? gt`${{ done: formatBytes(transfer.loaded) }} · ${{ speed: formatBytes(transfer.rate) }}/s`
            : gt`${{ percent }}% · ${{ speed: formatBytes(transfer.rate) }}/s`;
        case "done":
          return transfer.path ? gt`Saved to ${{ path: transfer.path }}` : gt`Downloaded`;
        case "cancelled":
          return gt({ context: "file transfer state" })`Cancelled`;
        default:
          return transfer.error ?? gt`The transfer failed.`;
      }
    },
  };
}

export type RemoteTransfers = ReturnType<typeof useRemoteTransfers>;

export function RemoteTransferList(props: { readonly transfers: RemoteTransfers }) {
  const gt = useGT();
  const { transfers } = props;
  if (transfers.transfers.length === 0) return null;
  return (
    <ul
      aria-label={gt`File transfers`}
      className="pointer-events-auto absolute right-3 bottom-3 z-20 flex max-h-[45%] w-80 max-w-[calc(100%-1.5rem)] flex-col-reverse gap-1.5 overflow-y-auto"
    >
      {transfers.transfers.toReversed().map((transfer) => {
        const percent = transferPercent(transfer);
        const sendingPercent =
          transfer.total !== null && transfer.total > 0 && (transfer.sending ?? 0) > 0
            ? Math.min(
                99,
                Math.floor(((transfer.loaded + (transfer.sending ?? 0)) / transfer.total) * 100),
              )
            : 0;
        const Icon = transfer.direction === "upload" ? ArrowUpIcon : ArrowDownIcon;
        return (
          <li
            key={transfer.id}
            className="flex shrink-0 items-center gap-2.5 rounded-pac-card border border-foreground/10 bg-card px-3 py-2 text-card-foreground shadow-sm"
          >
            <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="truncate text-sm font-medium leading-5">{transfer.name}</span>
              {transfer.state === "running" ? (
                <span className="relative h-1 overflow-hidden rounded-full bg-foreground/10">
                  {sendingPercent > (percent ?? 0) ? (
                    <span
                      className="absolute inset-y-0 left-0 block bg-foreground/25"
                      style={{ width: `${sendingPercent}%` }}
                    />
                  ) : null}
                  <span
                    className="relative block h-full bg-foreground/70"
                    style={{ width: `${percent ?? 0}%` }}
                  />
                </span>
              ) : null}
              <span
                className={cn(
                  "truncate text-xs leading-4 text-muted-foreground",
                  transfer.state === "failed" && "text-destructive",
                )}
              >
                {transfers.describe(transfer)}
              </span>
            </div>
            {transfer.state === "failed" && transfer.resumable ? (
              <button
                type="button"
                aria-label={gt`Retry ${{ name: transfer.name }}`}
                onClick={() => void transfers.retry(transfer.id)}
                className="flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/6 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <RotateCwIcon className="size-3.5" />
              </button>
            ) : null}
            <button
              type="button"
              aria-label={
                transfer.state === "running"
                  ? gt`Cancel ${{ name: transfer.name }}`
                  : gt`Dismiss ${{ name: transfer.name }}`
              }
              onClick={() =>
                transfer.state === "running"
                  ? transfers.cancel(transfer.id)
                  : transfers.dismiss(transfer.id)
              }
              className="flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/6 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <XIcon className="size-3.5" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function UploadPicker(props: {
  readonly label: string;
  readonly onSelect: ((files: readonly File[]) => Promise<void>) | undefined;
  readonly onComplete?: () => void;
  readonly directory?: string | null;
}) {
  return (
    <label className="flex min-h-9 cursor-pointer items-center justify-center gap-2 rounded-full bg-foreground/5 px-3 text-sm hover:bg-foreground/10 focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring has-disabled:cursor-not-allowed has-disabled:opacity-50">
      <ArrowUpIcon className="size-4 shrink-0" />
      {props.label}
      <input
        type="file"
        aria-description={props.directory ?? undefined}
        multiple
        disabled={!props.onSelect}
        className="sr-only"
        onChange={async (event) => {
          const picker = event.currentTarget;
          const files = Array.from(picker.files ?? []);
          picker.value = "";
          if (!files.length || !props.onSelect || !picker.isConnected) return;
          await props.onSelect(files);
          if (picker.isConnected) props.onComplete?.();
        }}
      />
    </label>
  );
}

/** The toolbar's 「文件」 and the standalone transfer window share a device browser. */
export function RemoteFilesPanel(props: {
  readonly api: PacApi;
  readonly device: Pick<PacLinkedDevice, "slug" | "id" | "name">;
  readonly transfers: RemoteTransfers;
  readonly standalone?: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const opened = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- report one opening per mounted panel, including standalone file windows.
  useEffect(() => {
    if (!opened.current) appUsage(pacApiScope(props.api)).action("remote_files_opened");
    opened.current = true;
  }, [props.api]);
  const toDownloads = (
    <UploadPicker
      label={gt`Upload to Downloads`}
      onSelect={async (files) => void (await props.transfers.upload(files))}
    />
  );
  return (
    <aside
      data-pac-remote-files=""
      aria-label={gt`Files on ${{ device: props.device.name }}`}
      className={cn(
        "flex min-w-0 flex-col gap-3 border-l border-foreground/10 bg-background p-3 text-foreground",
        props.standalone ? "flex-1" : "w-80 max-w-[85vw] shrink-0",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="truncate text-sm font-semibold leading-5">
          {gt`Files on ${{ device: props.device.name }}`}
        </h2>
        <button
          type="button"
          aria-label={gt`Close files`}
          onClick={props.onClose}
          className="flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/6 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <XIcon className="size-4" />
        </button>
      </div>
      {!props.standalone && toDownloads}
      <PacDeviceFolderBrowser
        key={props.device.id}
        api={props.api}
        slug={props.device.slug}
        deviceId={props.device.id}
        initialPath="~"
        fill
        onPickFile={(entry) => void props.transfers.download(entry)}
        {...(props.standalone && {
          renderFileActions: ({ directory, refreshing, reload, selected, clearSelection }) => (
            <div className="flex flex-wrap items-center gap-2">
              {/* Remount the picker on navigation so a late selection cannot change targets. */}
              <UploadPicker
                key={directory ?? ""}
                label={gt`Upload to current folder`}
                directory={directory}
                onSelect={
                  directory
                    ? async (files) => void (await props.transfers.upload(files, directory))
                    : undefined
                }
                onComplete={() => {
                  if (currentPacApi(props.api) === props.api) reload();
                }}
              />
              {toDownloads}
              <PillButton
                disabled={!selected.length}
                onClick={() => {
                  clearSelection();
                  void props.transfers.downloadMany(selected);
                }}
              >
                <ArrowDownIcon />
                {gt`Download selected (${{ count: selected.length }})`}
              </PillButton>
              <PillButton
                tone="ghost"
                className="ml-auto size-9 px-0"
                disabled={refreshing}
                aria-label={gt`Refresh`}
                onClick={reload}
              >
                <RotateCwIcon className={cn(refreshing && "animate-spin")} />
              </PillButton>
            </div>
          ),
        })}
      />
      <p className="text-xs leading-4 text-muted-foreground">
        {gt`Click a file to download it. Drop files on the screen to send them to the Downloads folder of ${{ device: props.device.name }}.`}
      </p>
    </aside>
  );
}
