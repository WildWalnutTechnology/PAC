import { ProviderDriverKind } from "@t3tools/contracts";
import {
  WORKSPACE_COMPUTER_DESKTOP_ID,
  type InstalledApp,
  type PacActivityItem,
  type PacActivityKind,
} from "@t3tools/pac-contracts";
import { useGT, useMessages } from "gt-react";
import { AppWindowIcon, CpuIcon } from "lucide-react";
import { useState } from "react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";

import { appName } from "../appNames";
import { DockAppIcon, useEntryTitle } from "../desktop/glyphs";
import { resolveDesktopTerminalTabLabel } from "../desktop/terminalWindow.logic";
import { rowOrder, windowOf, type ActivityGroup } from "./activity.logic";

/** The names ACO gives its AI sessions: the driver that draws the logo, and the product. */
const HARNESSES: Readonly<Record<string, readonly [driver: string, name: string]>> = {
  claude: ["claudeAgent", "Claude Code"],
  codex: ["codex", "Codex"],
};
const harnessOf = (agent = "") => HARNESSES[agent] ?? ([agent, agent] as const);

/** Names an item as the App does elsewhere. */
export function useItemName() {
  const gt = useGT();
  const messages = useMessages();
  const entryTitle = useEntryTitle();
  return ({ agent, busy, kind, target = "", title }: PacActivityItem): string => {
    switch (kind) {
      case "desktop":
        if (title) return title;
        return target === WORKSPACE_COMPUTER_DESKTOP_ID
          ? gt`Conversations`
          : entryTitle("computer", null);
      case "app":
        return appName(target, title ?? target);
      case "agent":
        return title ?? harnessOf(agent)[1];
      case "terminal":
        return resolveDesktopTerminalTabLabel(
          target,
          title === undefined ? null : { label: title, hasRunningSubprocess: busy === true },
          messages,
          entryTitle("terminal", null),
        );
      case "browser":
        return entryTitle("dev-browser", null);
      case "container":
        return title ?? target;
      case "other":
        return gt`Other programs`;
      case "system":
        return gt`ACO and the system`;
    }
  };
}

export function useGroupTitle() {
  const gt = useGT();
  const entryTitle = useEntryTitle();
  return (kind: PacActivityKind): string => {
    switch (kind) {
      case "desktop":
        return entryTitle("computer", null);
      case "agent":
        return gt`AI sessions`;
      case "terminal":
        return gt`Terminals`;
      case "container":
        return gt`Other containers`;
      case "other":
        return gt`Other programs`;
      default:
        return gt`Apps`;
    }
  };
}

/**
 * The line under a name. An Agent 电脑 tells what it has open: how many Chrome windows and tabs, and
 * its other windows by name. An AI session with a title tells which AI it is.
 */
export function useItemDetail() {
  const gt = useGT();
  return ({ agent, kind, starting, tabs, title, windows }: PacActivityItem): string => {
    if (starting) return gt`Starting…`;
    if (kind === "agent" && title) return harnessOf(agent)[1];
    if (!windows) return "";
    if (!windows.length) return gt`No open windows`;
    const chrome = windows.filter((window) => window.chrome).length;
    const others = windows.flatMap(({ app, chrome, title }) => (chrome ? [] : [app || title]));
    return [
      ...(chrome ? [`${gt`Chrome windows`} ${chrome}`] : []),
      ...(chrome && tabs !== undefined ? [`${gt`Tabs`} ${tabs}`] : []),
      ...new Set(others),
    ].join(" · ");
  };
}

/** Marks what is at work, and would be interrupted. */
export function BusyMark({
  item: { busy, kind },
  inline,
}: {
  readonly item: PacActivityItem;
  readonly inline?: boolean;
}) {
  const gt = useGT();
  if (!busy) return null;
  return (
    <span
      className={
        inline
          ? "flex min-w-0 items-center gap-1.5"
          : "shrink-0 rounded-full bg-pac-ok/12 px-1.5 text-3xs leading-4 text-pac-ok-text"
      }
    >
      {inline && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-pac-ok" />}
      {kind === "desktop"
        ? gt({ context: "an Agent works on this computer now" })`Agent working`
        : gt({ context: "thread status" })`Working`}
    </span>
  );
}

export function ItemIcon(props: {
  readonly item: PacActivityItem;
  readonly apps: readonly InstalledApp[] | undefined;
  readonly size: number;
}) {
  const { agent, kind, target } = props.item;
  const window = windowOf(props.item);
  if (window || kind === "terminal" || kind === "container")
    return (
      <DockAppIcon
        appId={window?.appId ?? (kind === "terminal" ? "pac.terminal" : (target ?? ""))}
        apps={props.apps}
        size={props.size}
      />
    );
  if (kind === "agent") {
    const [driver, name] = harnessOf(agent);
    return <ProviderInstanceIcon driverKind={ProviderDriverKind.make(driver)} displayName={name} />;
  }
  const Icon = kind === "system" ? CpuIcon : AppWindowIcon;
  return <Icon aria-hidden size={18} className="text-muted-foreground" />;
}

/**
 * Keeps rows in place while the pointer is over them. The list sorts itself again with every
 * reading, and a click must not land on a row that has just moved there.
 */
export function useHeldRows() {
  const [held, setHeld] = useState<readonly string[]>([]);
  const hold = (groups: readonly ActivityGroup[]) => ({
    onPointerEnter: () => setHeld(rowOrder(groups)),
    onPointerLeave: () => setHeld([]),
  });
  return [held, hold] as const;
}
