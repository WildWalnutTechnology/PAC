/** Shared anatomy of the software update page: grouped cards of same-sized rows. */
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import { SettingsBlock } from "./ui";

/** A titled card whose rows are separated by hairlines. */
export function UpdateGroup(props: {
  readonly id?: string;
  readonly title: ReactNode;
  readonly tag?: ReactNode;
  readonly action?: ReactNode;
  readonly note?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <SettingsBlock {...(props.id ? { id: props.id } : {})} className="gap-2">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1">
        <h2 className="flex min-w-0 items-center gap-2 text-sm font-semibold leading-5 text-foreground">
          <span className="min-w-0 truncate">{props.title}</span>
          {props.tag ? (
            <span className="shrink-0 text-xs font-normal leading-4 text-muted-foreground">
              {props.tag}
            </span>
          ) : null}
        </h2>
        {props.action ? (
          <div className="flex max-w-full flex-wrap items-center gap-2">{props.action}</div>
        ) : null}
      </div>
      <div
        data-pac-update-group=""
        className="flex flex-col divide-y divide-foreground/6 overflow-hidden rounded-pac-card border border-foreground/10 bg-card"
      >
        {props.children}
      </div>
      {props.note ? (
        <p className="px-1 text-xs leading-4.5 text-muted-foreground">{props.note}</p>
      ) : null}
    </SettingsBlock>
  );
}

/** The 40px tile every row starts with, so icons and logos line up. */
export function UpdateIcon(props: { readonly children: ReactNode; readonly className?: string }) {
  return (
    <span
      aria-hidden
      data-pac-update-icon=""
      className={cn(
        "flex size-10 shrink-0 items-center justify-center rounded-lg border border-foreground/8 bg-foreground/[0.03] text-foreground [&_svg]:size-5",
        props.className,
      )}
    >
      {props.children}
    </span>
  );
}

/** One component: icon, name and version on the left; status and action on the right. */
export function UpdateRow(props: {
  readonly id?: string;
  readonly icon: ReactNode;
  readonly title: ReactNode;
  readonly version?: ReactNode;
  readonly description?: ReactNode;
  readonly status?: ReactNode;
  readonly action?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <div id={props.id} data-pac-update-row="" className="flex min-w-0 flex-col gap-3 px-5 py-4">
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        {props.icon}
        <div className="flex min-w-[min(100%,12rem)] flex-1 flex-col gap-0.5 wrap-anywhere">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-sm font-semibold leading-5 text-foreground">{props.title}</span>
            {props.version ? (
              <span className="font-mono text-xs leading-4 text-muted-foreground tabular-nums">
                {props.version}
              </span>
            ) : null}
          </div>
          {props.description ? (
            <div className="text-xs leading-4.5 text-muted-foreground">{props.description}</div>
          ) : null}
        </div>
        {props.status || props.action ? (
          <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-3">
            {props.status}
            {props.action}
          </div>
        ) : null}
      </div>
      {props.children ? (
        <div className="flex min-w-0 flex-col gap-3 @md:pl-14">{props.children}</div>
      ) : null}
    </div>
  );
}
