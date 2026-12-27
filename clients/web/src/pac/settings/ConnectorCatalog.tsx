import type { McpServerPreset } from "@t3tools/pac-contracts";
import { T, useGT } from "gt-react";
import { CheckIcon, ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { moveGroupFocus } from "./ui";
import { cn } from "~/lib/utils";

import { ExtensionIcon } from "./ExtensionIcon";
import type { CatalogFilter } from "./connectorCatalog.logic";

export function ConnectorIcon(props: {
  readonly id: string;
  readonly title: string;
  readonly size?: "sm" | "md" | "lg";
  readonly className?: string;
}) {
  return <ExtensionIcon kind="mcp" {...props} />;
}

/** Up to four connected services' marks, overlapping, for the page header. */
export function ConnectedStack(props: {
  readonly items: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  if (props.items.length === 0) return null;
  const marks = new Map(props.items.map((item) => [item.id, item]));
  return (
    <button
      type="button"
      onClick={props.onClick}
      className="flex h-8 items-center gap-2 rounded-full pr-1.5 pl-1 text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <span className="flex -space-x-1.5">
        {[...marks.values()].slice(0, 4).map((item) => (
          <ConnectorIcon
            key={item.id}
            id={item.id}
            title={item.title}
            size="sm"
            className="ring-2 ring-background"
          />
        ))}
      </span>
      {gt`${{ count: props.items.length }} connected`}
      <ChevronRightIcon className="size-3.5" />
    </button>
  );
}

/** The filter chips: 全部, 已连接 and one per category. */
export function CatalogChips(props: {
  readonly value: CatalogFilter;
  readonly options: ReadonlyArray<{ readonly value: CatalogFilter; readonly label: string }>;
  readonly onChange: (value: CatalogFilter) => void;
}) {
  const gt = useGT();
  return (
    <div
      role="tablist"
      onKeyDown={moveGroupFocus}
      aria-label={gt`Connector categories`}
      className="flex flex-wrap gap-2"
    >
      {props.options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          tabIndex={props.value === option.value ? 0 : -1}
          aria-selected={props.value === option.value}
          onClick={() => props.onChange(option.value)}
          className={cn(
            "h-8 rounded-full px-3.5 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            props.value === option.value
              ? "bg-pac-action text-pac-ink"
              : "bg-foreground/[0.05] text-foreground/80 hover:bg-foreground/[0.09] hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** One catalog section: a heading, 查看全部 when trimmed, and a two-column grid of services. */
export function CatalogSection(props: {
  readonly title: ReactNode;
  readonly hidden?: number | undefined;
  readonly onShowAll?: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <section className="flex flex-col gap-1">
      <div className="flex min-h-7 items-center justify-between">
        <h2 className="text-lg font-semibold leading-6.5 text-foreground">{props.title}</h2>
        {props.hidden && props.onShowAll ? (
          <button
            type="button"
            onClick={props.onShowAll}
            className="flex min-h-8 items-center gap-1 rounded text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {gt`View all ${{ count: props.hidden }}`}
            <ChevronRightIcon className="size-3.5" />
          </button>
        ) : null}
      </div>
      <div className="grid grid-cols-1 gap-x-8 @min-[40rem]:grid-cols-2">{props.children}</div>
    </section>
  );
}

/** One service in the catalog grid: mark, name, one line, and 连接 or ✓ 已连接. */
export function CatalogCard(props: {
  readonly preset: McpServerPreset;
  readonly connected: boolean;
  readonly manage?: boolean;
  /** 令牌 / 免登录: how it connects when that is not a plain sign-in. */
  readonly hint?: string | undefined;
  readonly disabled?: boolean;
  readonly onConnect: () => void;
}) {
  const { preset } = props;
  return (
    <div className="flex min-w-0 items-center gap-3 py-2.5">
      <ConnectorIcon id={preset.id} title={preset.title} />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-sm font-semibold leading-5.5 text-foreground">
            {preset.title}
          </span>
          {props.hint ? (
            <span className="shrink-0 rounded-full bg-foreground/[0.05] px-1.5 text-xs leading-4 text-muted-foreground">
              {props.hint}
            </span>
          ) : null}
        </span>
        <span className="line-clamp-2 text-sm leading-5.5 text-muted-foreground">
          {preset.description}
        </span>
      </div>
      {props.connected ? (
        <span className="flex shrink-0 items-center gap-1 px-2 text-xs text-muted-foreground">
          <CheckIcon className="size-3.5 text-success" />
          <T>Connected</T>
        </span>
      ) : (
        <button
          type="button"
          disabled={props.disabled}
          onClick={props.onConnect}
          className="min-h-9 shrink-0 rounded-full border border-black/20 dark:border-white/32 px-4 text-sm font-semibold text-foreground outline-none transition-colors hover:bg-foreground/[0.11] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-50"
        >
          {props.manage ? <T>Manage</T> : <T context="add a connector">Connect</T>}
        </button>
      )}
    </div>
  );
}
