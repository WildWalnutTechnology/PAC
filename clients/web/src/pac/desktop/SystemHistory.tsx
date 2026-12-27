import { appUsage } from "../analytics";
import { pacApiScope } from "../cache/pacCache";
import {
  SYSTEM,
  type PacEventHistory,
  type PacFeedbackPreview,
  type PacSystemEvent,
} from "@t3tools/pac-contracts";
import { useGT, useLocale } from "gt-react";
import { ChevronRightIcon, FileTextIcon, HistoryIcon, RefreshCwIcon } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";
import { isPacApiError, type PacApi } from "../api";
import { systemUpdateFailureText } from "../updates/systemUpdateCopy";

function historyRows(events: PacSystemEvent[]) {
  // Repeated failures can have identical timestamps, even within one upgrade.
  const counts = new Map<string, number>();
  return events
    .map((event) => {
      const id = JSON.stringify(event);
      const count = (counts.get(id) ?? 0) + 1;
      counts.set(id, count);
      return { event, key: id + "#" + count };
    })
    .reverse();
}

function eventMarker(event: PacSystemEvent) {
  switch (event.kind === "update" ? event.phase : event.kind) {
    case "failed":
    case "appOutOfMemory":
    case "browserExited":
    case "displayExited":
      return "bg-pac-bad";
    case "diskLow":
    case "memoryLow":
    case "runtimeInterrupted":
    case "interrupted":
    case "rollingBack":
    case "rolledBack":
      return "bg-pac-warn";
    case "done":
    case "memoryRecovered":
    case "diskRecovered":
    case "healthPassed":
    case "connected":
      return "bg-pac-ok";
    default:
      return "bg-muted-foreground/60";
  }
}

function useEventLabel() {
  const gt = useGT();
  const events = {
    runtimeStarted: gt`ACO server started`,
    runtimeStopped: gt`ACO server stopped`,
    runtimeInterrupted: gt`Previous shutdown was not recorded`,
    connected: gt`Client connected`,
    disconnected: gt`Last client disconnected`,
    diskLow: gt`Low disk space`,
    diskRecovered: gt`Disk space recovered`,
    memoryLow: gt`Low memory`,
    memoryRecovered: gt`Memory pressure cleared`,
    appRestarted: gt`App container restarted`,
    appOutOfMemory: gt`App restarted after running out of memory`,
    browserExited: gt`Browser exited unexpectedly`,
    displayExited: gt`Desktop display exited unexpectedly`,
  };
  const phases = {
    preparing: gt`Preparing update`,
    downloading: gt`Downloading`,
    verifying: gt`Verifying`,
    installing: gt`Installing`,
    backingUp: gt`Backing up`,
    ready: gt`Waiting to switch versions`,
    restarting: gt`Restarting`,
    starting: gt`Starting`,
    rollingBack: gt`Rolling back`,
    backupSaved: gt`Backup saved`,
    healthPassed: gt`Health checks passed`,
    configPreserved: gt`Local settings preserved`,
    done: gt`Update complete`,
    failed: gt`Update failed`,
    rolledBack: gt`Rolled back`,
    interrupted: gt`Update interrupted`,
  };
  return (event: PacSystemEvent) => {
    if (event.kind !== "update") return events[event.kind] ?? gt`Unknown event`;
    if (event.error) return systemUpdateFailureText(event.error, event.target);
    const to = event.phase === "rolledBack" && event.previous ? " → " + event.previous : "";
    return "ACO " + event.target + to + " · " + (phases[event.phase] ?? gt`Unknown event`);
  };
}

async function runHistoryAction(
  action: () => Promise<void>,
  onError: (error: unknown) => void,
  finish: () => void,
) {
  try {
    await action();
  } catch (error) {
    onError(error);
  } finally {
    finish();
  }
}

export function SystemHistory({ api, canSend }: { api: PacApi; canSend: boolean }) {
  const gt = useGT();
  const locale = useLocale();
  const label = useEventLabel();
  const historyId = useId();
  const [history, setHistory] = useState<PacEventHistory>();
  const [preview, setPreview] = useState<PacFeedbackPreview>();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const reviewing = !!preview && canSend;
  const read = async () => {
    if (busy) return;
    setBusy(true);
    setNotice("");
    await runHistoryAction(
      async () => {
        const next = await api.get<PacEventHistory>(SYSTEM.events);
        if (!Array.isArray(next?.events)) throw new Error("Invalid history");
        setHistory(next);
      },
      (error) =>
        setNotice(
          isPacApiError(error) && error.status === 404
            ? gt`Update ACO to view system history.`
            : gt`Could not refresh. Check your connection and try again.`,
        ),
      () => setBusy(false),
    );
  };
  const prepare = async () => {
    if (busy) return;
    setBusy(true);
    setNotice("");
    await runHistoryAction(
      async () => {
        const value = await api.post<PacFeedbackPreview>(SYSTEM.feedbackPreview, {});
        if (typeof value?.message !== "string" || !value.ticket) throw new Error("Invalid preview");
        setPreview(value);
      },
      () => setNotice(gt`Could not create a report.`),
      () => setBusy(false),
    );
  };
  const confirm = async () => {
    if (!preview || !canSend || busy) return;
    const usage = appUsage(pacApiScope(api));
    setBusy(true);
    await runHistoryAction(
      async () => {
        const sent = await api.post<{ ok: boolean }>(SYSTEM.feedbackSend, {
          email: email.trim(),
          ticket: preview.ticket,
          confirmed: true,
        });
        if (!sent?.ok) throw new Error("No receipt");
        usage.action("feedback_submitted");
        setNotice(gt`Report sent to PAC support.`);
        setEmail("");
      },
      () => setNotice(gt`Delivery unconfirmed. Preview again before retrying.`),
      () => {
        setBusy(false);
        setPreview(undefined);
      },
    );
  };
  const date = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  return (
    <div
      data-aco-history=""
      className={cn(
        "min-w-0 text-xs",
        (history || notice || busy) && "basis-full border-t border-foreground/8 pt-3",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          type="button"
          aria-controls={historyId}
          aria-expanded={!!history}
          onClick={() => {
            if (history) {
              setHistory(undefined);
              setPreview(undefined);
              setNotice("");
              setEmail("");
            } else void read();
          }}
        >
          <HistoryIcon />
          {gt`System history`}
          <ChevronRightIcon aria-hidden className={cn(history && "rotate-90")} />
        </Button>
        {history && !reviewing ? (
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void read()}
            >
              <RefreshCwIcon />
              {gt`Refresh`}
            </Button>
            {canSend ? (
              <Button
                size="sm"
                variant="outline"
                type="button"
                disabled={busy}
                onClick={() => void prepare()}
              >
                <FileTextIcon />
                {gt`Preview report`}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div id={historyId} hidden={!history} className="mt-2 space-y-2">
        {history && !reviewing ? (
          <>
            {history.incomplete ? (
              <p className="text-pac-warn-text">{gt`Some events are unavailable.`}</p>
            ) : null}
            {history.events.length === 0 ? (
              <p className="text-muted-foreground">{gt`No events recorded.`}</p>
            ) : null}
            <ol
              aria-label={gt`System history`}
              tabIndex={history.events.length ? 0 : undefined}
              className="max-h-64 divide-y divide-foreground/6 overflow-y-auto overscroll-contain rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
            >
              {historyRows(history.events).map(({ event: e, key }) => (
                <li
                  key={key}
                  className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1 px-2 py-2 @md:grid-cols-[auto_1fr_auto]"
                >
                  <span
                    aria-hidden
                    className={cn("size-1.5 self-center rounded-full", eventMarker(e))}
                  />
                  <span className="min-w-0 text-pac-sm wrap-anywhere">{label(e)}</span>
                  <time
                    className="col-start-2 text-muted-foreground tabular-nums @md:col-start-3"
                    dateTime={e.at}
                  >
                    {Number.isFinite(Date.parse(e.at))
                      ? date.format(new Date(e.at))
                      : gt`Unavailable`}
                  </time>
                </li>
              ))}
            </ol>
          </>
        ) : null}
        {reviewing ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void confirm();
            }}
          >
            <p className="leading-5 text-muted-foreground">{gt`PAC support will receive only this report and your reply email.`}</p>
            <pre
              className="max-h-64 overflow-y-auto overscroll-contain rounded-lg bg-secondary/70 p-3 text-xs leading-5 wrap-anywhere whitespace-pre-wrap select-text focus-visible:outline-2 focus-visible:outline-ring"
              tabIndex={0}
            >
              {preview.message}
            </pre>
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 grow basis-56">
                <Input
                  type="email"
                  autoComplete="email"
                  maxLength={254}
                  required
                  value={email}
                  onChange={(e) => setEmail(e.currentTarget.value)}
                  placeholder={gt`Reply email`}
                  aria-label={gt`Reply email`}
                  disabled={busy}
                />
              </div>
              <div className="ml-auto flex flex-wrap justify-end gap-2">
                <Button
                  size="sm"
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setPreview(undefined);
                    setEmail("");
                  }}
                >{gt`Cancel`}</Button>
                <Button
                  size="sm"
                  type="submit"
                  disabled={busy || !email.trim()}
                >{gt`Send to PAC support`}</Button>
              </div>
            </div>
          </form>
        ) : null}
      </div>
      <p role="status" className="mt-2 text-muted-foreground empty:hidden">
        {busy ? gt`Working…` : notice}
      </p>
    </div>
  );
}
