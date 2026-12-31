import { useGT } from "gt-react";
import { CloudIcon, LaptopIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import { ConnectionModePicker, useConnectionChoiceNote } from "../connection/ConnectionModePicker";
import type { useConnectionModeChange } from "../connection/useConnectionModeChange";

import type { AccountMenuConnection } from "./accountMenu.logic";
import "./connectionPanel.css";

/** Up to this the reading is good. The ring around the phone's avatar uses the same limits. */
export const LATENCY_GOOD_MAX_MS = 100;
export const LATENCY_WARNING_MAX_MS = 800;

/** The PAC Channel mark: an arch the connection passes through. */
function ChannelIcon() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4.5"
    >
      <path d="M4 20v-7a8 8 0 0 1 16 0v7M9 20v-6a3 3 0 0 1 6 0v6" />
    </svg>
  );
}

function RouteNode(props: { readonly filled?: boolean; readonly children: ReactNode }) {
  return (
    <span
      className={cn(
        "flex size-9 shrink-0 items-center justify-center rounded-full border [&>svg]:size-4.5",
        props.filled
          ? "border-pac-action bg-pac-action text-pac-ink"
          : "border-foreground/15 bg-popover",
      )}
    >
      {props.children}
    </span>
  );
}

/** This device, what the connection passes through, and the cloud computer. */
function RoutePicture(props: {
  readonly path: AccountMenuConnection["path"];
  readonly slow: boolean;
  readonly blocked: boolean;
}) {
  const gt = useGT();
  const { path } = props;
  const middle = props.blocked
    ? gt`No direct path`
    : path === "relay"
      ? gt`PAC Channel`
      : path === "direct"
        ? gt({ context: "connection path, peer to peer" })`Direct`
        : null;
  return (
    <div data-pac-route={path ?? "none"} data-quality={props.slow ? "slow" : undefined}>
      <div aria-hidden className="flex items-center">
        <RouteNode>
          <LaptopIcon />
        </RouteNode>
        {path === "direct" ? (
          <span data-pac-route-line="" />
        ) : (
          <>
            <span data-pac-route-line={path === null ? "none" : ""} data-half="first" />
            {path === "relay" ? (
              <RouteNode filled>
                <ChannelIcon />
              </RouteNode>
            ) : props.blocked ? (
              <XIcon className="mx-2 size-4.5 shrink-0 text-pac-bad-text" />
            ) : null}
            <span data-pac-route-line={path === null ? "none" : ""} data-half="second" />
          </>
        )}
        <RouteNode>
          <CloudIcon />
        </RouteNode>
      </div>
      <div className="grid grid-cols-[1fr_auto_1fr] gap-2 pt-2 text-xs leading-4 text-muted-foreground">
        <span className="truncate">{gt`Your device`}</span>
        <span className={cn("font-semibold", props.blocked ? "text-pac-bad-text" : "text-pac-fg")}>
          {middle}
        </span>
        <span className="truncate text-end">{gt`Cloud computer`}</span>
      </div>
    </div>
  );
}

export function ConnectionPanel(props: {
  readonly connection: AccountMenuConnection;
  readonly speedLabel: string | null;
  readonly change: ReturnType<typeof useConnectionModeChange>;
  readonly allowDirectOnly?: boolean | undefined;
}) {
  const gt = useGT();
  const { change, connection } = props;
  const { mode } = connection;
  const choiceNote = useConnectionChoiceNote(mode);
  const online = connection.tone === "online";
  const latency = online ? connection.latencyMs : null;
  const slow = latency !== null && latency > LATENCY_GOOD_MAX_MS;
  const verySlow = latency !== null && latency > LATENCY_WARNING_MAX_MS;
  // Between attempts only. While one runs, the outcome is not known yet.
  const blocked = mode === "direct-only" && connection.tone === "offline";
  const [dot, headline] = blocked
    ? ["bg-pac-bad", gt`Can’t connect`]
    : connection.tone === "offline"
      ? ["bg-muted-foreground", gt`Offline`]
      : connection.tone === "connecting"
        ? ["bg-warning", gt`Connecting…`]
        : latency === null
          ? ["bg-success", gt`Connected`]
          : [
              verySlow ? "bg-pac-bad" : slow ? "bg-warning" : "bg-success",
              slow
                ? gt({ context: "connection latency" })`Slow`
                : gt({ context: "connection latency" })`Smooth`,
            ];
  const caption = blocked
    ? gt`Direct connection failed`
    : !online
      ? null
      : connection.path === "relay"
        ? gt`Via PAC Channel`
        : connection.path === "direct"
          ? gt({ context: "connection path, peer to peer" })`Direct`
          : null;
  const note = blocked
    ? gt`The direct connection didn’t reach the cloud computer. Auto will also try PAC Channel.`
    : mode === "gateway"
      ? choiceNote
      : (change.deviceNotice ?? choiceNote);
  return (
    <div className="grid gap-4 px-3 pt-1 pb-3">
      <div className="flex items-end justify-between gap-3">
        <div className="grid gap-1.5">
          <span className="text-pac-sm text-muted-foreground">{gt`Latency`}</span>
          <span
            className={cn(
              "flex items-baseline gap-1 tabular-nums",
              verySlow ? "text-pac-bad-text" : slow && "text-pac-warn-text",
            )}
          >
            <span
              data-pac-latency=""
              className={latency === null ? "text-muted-foreground" : undefined}
            >
              {latency ?? "–"}
            </span>{" "}
            {latency !== null ? (
              <span className="text-lg leading-6 text-muted-foreground">ms</span>
            ) : online ? (
              <span className="text-pac-sm text-muted-foreground">{gt`Measuring…`}</span>
            ) : null}
          </span>
        </div>
        <div role="status" className="grid min-w-0 justify-items-end gap-1 pb-1.5 text-end">
          <span className="flex items-center gap-2 text-pac-sm font-semibold">
            <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dot)} />
            {headline}
          </span>
          {caption ? <span className="text-xs text-muted-foreground">{caption}</span> : null}
          {props.speedLabel ? (
            <span className="text-xs text-muted-foreground tabular-nums">{props.speedLabel}</span>
          ) : null}
        </div>
      </div>
      <RoutePicture path={online ? connection.path : null} slow={slow} blocked={blocked} />
      {mode !== null ? (
        <div className="grid gap-2.5">
          <div className="flex min-h-9.5 items-center">
            <ConnectionModePicker
              label={gt`Connection mode`}
              mode={change.submitting ? "switching" : mode}
              disabled={change.confirming}
              fill
              {...(props.allowDirectOnly === undefined
                ? {}
                : { allowDirectOnly: props.allowDirectOnly })}
              onChange={change.onChange}
            />
          </div>
          {change.confirming ? (
            <div className="rounded-md bg-muted/60 px-2 py-2 text-sm">
              <p className="font-medium">{change.confirmTitle}</p>
              <p className="pt-0.5 text-xs leading-5 text-muted-foreground">
                {change.confirmWarning}
              </p>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={change.submitting}
                  className="rounded-md px-2 py-1 text-muted-foreground outline-none hover:bg-accent focus-visible:bg-accent"
                  onClick={change.cancel}
                >
                  {(gt`Cancel`)}
                </button>
                <button
                  type="button"
                  disabled={change.submitting}
                  data-pac-account-use-auto=""
                  className="rounded-md px-2 py-1 text-destructive outline-none hover:bg-destructive/10 focus-visible:bg-destructive/10"
                  onClick={change.confirm}
                >
                  {change.confirmLabel}
                </button>
              </div>
            </div>
          ) : change.error !== null ? (
            <p role="alert" className="text-xs leading-4.5 text-destructive">
              {change.error}
            </p>
          ) : (
            <p className="min-h-9 text-xs leading-4.5 text-muted-foreground">
              {change.submitting ? null : note}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
