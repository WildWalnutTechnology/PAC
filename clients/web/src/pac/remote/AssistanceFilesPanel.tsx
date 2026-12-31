
import { useGT } from "gt-react";
import { ArrowDownToLineIcon, FileIcon, PaperclipIcon, XIcon } from "lucide-react";
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { formatBytes } from "../settings/data.logic";
import { PillButton } from "../settings/ui";
import { ASSISTANCE_BUFFER_LIMIT } from "./assistanceFilePackets";
import { canStreamAssistanceFile, chooseAssistanceFile } from "./assistanceFileSink";
import {
  ASSISTANCE_FILE_ACCEPT,
  type AssistanceFiles,
  type AssistanceFileState,
} from "./remoteAssistanceFiles";
import { transferPercent } from "./remoteFiles.logic";

const compact = "min-h-8 gap-1.5 px-3 text-xs";
const limit = ASSISTANCE_BUFFER_LIMIT / (1024 * 1024) + " MiB";

function FileSummary(props: {
  readonly file: Pick<File, "name" | "size">;
  readonly children?: ReactNode;
}) {
  const { name, size } = props.file;
  // Keep the extension visible even in the narrow host dialog.
  const dot = name.lastIndexOf(".");
  return (
    <div className="flex min-w-0 flex-1 basis-36 items-center gap-2">
      <FileIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <Tooltip>
            <TooltipTrigger
              render={<bdi className="flex min-w-0 font-medium" dir="ltr" tabIndex={0} />}
            >
              <span className="truncate">{dot > 0 ? name.slice(0, dot) : name}</span>
              {dot > 0 && <span className="max-w-16 shrink-0 truncate">{name.slice(dot)}</span>}
            </TooltipTrigger>
            <TooltipPopup>
              <bdi className="wrap-anywhere" dir="ltr">
                {name}
              </bdi>
            </TooltipPopup>
          </Tooltip>
          <span className="shrink-0 text-muted-foreground tabular-nums">{formatBytes(size)}</span>
        </div>
        {props.children}
      </div>
    </div>
  );
}

function FileLimit() {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="text-muted-foreground" tabIndex={0} />}>
        {gt`Supported file types`}
      </TooltipTrigger>
      <TooltipPopup className="max-w-60 wrap-anywhere">
        {ASSISTANCE_FILE_ACCEPT.split(",").join(", ")}
        <p>{gt`For files over ${{ limit }}, choose where to save before receiving.`}</p>
      </TooltipPopup>
    </Tooltip>
  );
}

function ChooseFile({ files, host }: { readonly files: AssistanceFiles; readonly host: boolean }) {
  const gt = useGT();
  const picker = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<{
    files: AssistanceFiles;
    selection: readonly { file: File; id: string }[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const selection = draft?.files === files ? draft.selection : null;
  if (selection?.length) {
    const send = () => {
      const result = files.send(
        selection.length === 1 ? selection[0]!.file : selection.map(({ file }) => file),
      );
      if (!result) return;
      setDraft(null);
      switch (result) {
        case "invalid-name":
          return setError(gt`Invalid file name or unsupported file type.`);
        case "too-large":
        case "empty":
          return setError(gt`Choose a nonempty file.`);
        case "closed":
          return setError(gt`Not connected`);
        case "busy":
          return setError(gt`The transfer failed.`);
      }
    };
    return (
      <>
        {selection.length === 1 ? (
          <FileSummary file={selection[0]!.file} />
        ) : (
          <ol className="max-h-28 min-w-0 grow basis-full space-y-1 overflow-y-auto">
            {selection.map(({ file, id }, index) => (
              <li key={id} className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {index + 1}/{selection.length}
                </span>
                <FileSummary file={file} />
              </li>
            ))}
          </ol>
        )}
        <div className="flex flex-wrap gap-1">
          <PillButton className={compact} tone="ghost" onClick={() => setDraft(null)}>
            {(gt`Cancel`)}
          </PillButton>
          <PillButton className={compact} tone="primary" onClick={send}>
            {gt`Send`}
          </PillButton>
        </div>
      </>
    );
  }
  const label = host ? gt`Choose` : gt`Send file`;
  return (
    <>
      <input
        hidden
        ref={picker}
        type="file"
        multiple
        accept={ASSISTANCE_FILE_ACCEPT}
        aria-label={label}
        onChange={(event) => {
          const selected = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (!selected.length) return;
          setError(null);
          setDraft({
            files,
            selection: selected.map((file, position) => ({ file, id: `${position}:${file.name}` })),
          });
        }}
      />
      <PillButton
        className={compact}
        onClick={(event) => {
          if (!host || event.detail <= 1) picker.current?.click();
        }}
      >
        <PaperclipIcon aria-hidden />
        {label}
      </PillButton>
      {error ? (
        <span role="alert" className="min-w-0 flex-1 basis-36 text-destructive">
          {error}
        </span>
      ) : (
        <FileLimit />
      )}
    </>
  );
}

function Transfer({
  files,
  state,
  pauseForSave,
}: {
  readonly files: AssistanceFiles;
  readonly state: AssistanceFileState;
  readonly pauseForSave: () => boolean;
}) {
  const gt = useGT();
  const [saveError, setSaveError] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const { phase, id, name, bytes, size, batch } = state;
  const streamed = size > ASSISTANCE_BUFFER_LIMIT;
  const unavailable = streamed && !canStreamAssistanceFile();
  const accept = async () => {
    if (!streamed) return files.accept(id);
    const current = () => {
      const latest = files.snapshot();
      return (
        latest.phase === "pending" &&
        latest.id === id &&
        latest.name === name &&
        latest.size === size
      );
    };
    if (choosing || !current() || !pauseForSave()) return;
    setSaveError(false);
    setChoosing(true);
    try {
      const target = await chooseAssistanceFile(name, size, current);
      if (!target) {
        if (current()) setSaveError(true);
      } else if (!current()) {
        await target.abort();
      } else files.accept(id, target);
    } catch (error) {
      if (current() && !(error instanceof DOMException && error.name === "AbortError"))
        setSaveError(true);
    }
    setChoosing(false);
  };
  const hasNext = phase === "received" && batch && batch.index < batch.total;
  const percent = transferPercent({ loaded: bytes, total: size }) ?? 0;
  const active = phase === "sending" || phase === "receiving";
  const save = () => {
    setSaveError(false);
    try {
      const file = files.save(id);
      if (!file || file.name !== name || file.size !== size) return setSaveError(true);
      const link = document.createElement("a");
      const url = URL.createObjectURL(file);
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      link.href = url;
      link.download = file.name;
      link.click();
    } catch {
      setSaveError(true);
    }
  };
  const status = {
    idle: null,
    closed: null,
    pending: null,
    offering: gt`Waiting for approval`,
    waiting: gt`Waiting for the recipient to continue`,
    sending: gt`Sending`,
    receiving: gt`Receiving`,
    sent: gt`Sent`,
    received: streamed ? gt`File saved` : gt`Received`,
    declined: gt`Declined`,
    cancelled: gt`Cancelled`,
    failed: gt`The transfer failed.`,
  }[phase];
  const dismiss = hasNext ? gt`Next file` : gt`Dismiss ${{ name }}`;
  return (
    <>
      {batch && (
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {batch.index}/{batch.total}
        </span>
      )}
      <FileSummary file={state}>
        {phase === "pending" && streamed ? (
          <span
            role={saveError || unavailable ? "alert" : "status"}
            className={saveError || unavailable ? "text-destructive" : "text-muted-foreground"}
          >
            {unavailable
              ? gt`Update PAC to receive large files.`
              : gt`Choose a new file with the same extension.`}
          </span>
        ) : phase === "failed" || (phase === "received" && saveError) ? (
          <div role="alert" className="text-destructive">
            {saveError ? gt`Download failed` : status}
          </div>
        ) : phase === "pending" ? (
          <span role="status" className="sr-only">
            {gt`Accept file`} · {name} · {formatBytes(size)}
          </span>
        ) : (
          <div className="flex items-center gap-2 text-muted-foreground">
            <span role="status">{status}</span>
            {active && (
              <>
                <progress
                  className="h-1 min-w-0 flex-1 accent-foreground"
                  aria-label={name}
                  value={percent}
                  max={100}
                />
                <span className="tabular-nums">{percent}%</span>
              </>
            )}
          </div>
        )}
      </FileSummary>
      <div className="flex flex-wrap items-center gap-1">
        {phase === "pending" ? (
          <>
            <PillButton
              className={compact}
              tone="ghost"
              disabled={choosing}
              onClick={() => files.decline(id)}
            >
              {gt`Decline`}
            </PillButton>
            <PillButton
              className={compact}
              tone="primary"
              disabled={choosing || unavailable}
              onClick={() => void accept()}
            >
              {streamed ? gt`Accept and save…` : gt`Accept file`}
            </PillButton>
          </>
        ) : active || phase === "offering" || phase === "waiting" ? (
          <PillButton className={compact} onClick={() => files.cancel(id)}>
            {(gt`Cancel`)}
          </PillButton>
        ) : (
          <>
            {phase === "received" && !streamed && (
              <PillButton className={compact} tone="primary" onClick={save}>
                <ArrowDownToLineIcon aria-hidden />
                {gt`Save file`}
              </PillButton>
            )}
            <PillButton
              className="min-h-8 min-w-8 px-1 pointer-coarse:min-w-11"
              tone="ghost"
              aria-label={dismiss}
              title={dismiss}
              onClick={() => files.dismiss(id)}
            >
              {hasNext ? dismiss : <XIcon aria-hidden />}
            </PillButton>
          </>
        )}
      </div>
    </>
  );
}

export function AssistanceFilesPanel({
  files,
  setHostPaused,
}: {
  readonly files: AssistanceFiles;
  readonly setHostPaused?: (files: AssistanceFiles, paused: boolean) => boolean;
}) {
  const gt = useGT();
  const state = useSyncExternalStore(files.subscribe, files.snapshot);
  const [pausedFiles, setPausedFiles] = useState<AssistanceFiles | null>(null);
  const paused = pausedFiles === files;
  const pause = (next: boolean) => {
    if (!setHostPaused?.(files, next)) return false;
    setPausedFiles(next ? files : null);
    return true;
  };
  if (state.phase === "closed" && !paused) return null;
  return (
    <section
      aria-label={gt`File transfers`}
      className="flex min-w-0 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-foreground"
    >
      {paused && (
        <div className="flex w-full flex-wrap items-center justify-between gap-1">
          <span role="status" className="min-w-0 flex-1 basis-36 text-muted-foreground">
            {state.phase === "idle"
              ? gt`Remote control is paused. Choose a file on this computer.`
              : gt`Paused`}
          </span>
          {state.phase !== "pending" && state.phase !== "received" && (
            <PillButton
              className={compact}
              onClick={() => pause(false)}
            >{gt`Resume control`}</PillButton>
          )}
        </div>
      )}
      {state.phase === "idle" ? (
        setHostPaused && !paused ? (
          <>
            <PillButton className={compact} onClick={() => pause(true)}>
              <PaperclipIcon aria-hidden />
              {gt`Send file`}
            </PillButton>
            <FileLimit />
          </>
        ) : (
          <ChooseFile files={files} host={!!setHostPaused} />
        )
      ) : (
        state.phase !== "closed" && (
          <Transfer
            key={state.id}
            files={files}
            state={state}
            pauseForSave={() => !setHostPaused || paused || pause(true)}
          />
        )
      )}
    </section>
  );
}
