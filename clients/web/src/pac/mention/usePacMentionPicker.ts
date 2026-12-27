import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { PAC_HERE_MENTION_ID, type InstalledApp } from "@t3tools/pac-contracts";
import { isPathSuggestionCurrent, type ComposerTrigger } from "~/composer-logic";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import type { ComposerCommandItem } from "~/components/chat/ComposerCommandMenu";
import { useThreadVisibleTurnItems, useVisibleThreadShells } from "~/state/entities";
import { useEnvironmentIdentities } from "~/state/environments";
import { offersLinkedEnvironmentsAtom } from "~/state/peerLinks";

import { reloadDesktopApps, useDesktopCache } from "../desktop/desktopStore";
import { usePacApiFor } from "../usePacApi";
import { isPacProduct } from "../product";
import { pacPlatformLabel } from "../workspace/computers.logic";
import { usePacComputerLink } from "../workspace/useComputerLink";
import { usePacComputers } from "../workspace/useComputers";
import { usePacWorkspaceId } from "../workspaceScope";
import { pacThreadAppComputer } from "../workspace/computers.logic";
import {
  matchesPacMentionQuery,
  outputMentionItems,
  pacAppLastUsed,
  pacAgentComputerMentionItem,
  pacAppMentionItems,
  pacComputerMentionItems,
  pacCreateAppMentionItem,
  pacMentionTabOf,
  readPacMentionRecents,
  recentThreadMentionItems,
  usablePacMentionRecents,
  withPacMentionUsed,
  writePacMentionRecents,
  type PacMentionReply,
  type PacUnavailableDevice,
} from "./mentionPicker.logic";

import {
  usePickerCategories,
  type PickerNavigation,
  type PacMentionSection,
} from "./pickerCategories";

const THREADS_SHOWN = 10;
const OUTPUTS_SHOWN = 20;

function localStorageOrNull(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export type { PacMentionSection } from "./pickerCategories";
export interface PacMentionPicker {
  /** The @ picker replaces the plain list: PAC App, an @ trigger, not answering a question. */
  readonly active: boolean;
  readonly navigation: PickerNavigation;
  /** Left and right switch categories only before the user starts typing a query. */
  readonly stepTab: (direction: -1 | 1) => boolean;
  readonly sections: ReadonlyArray<PacMentionSection>;
  /** What keyboard navigation walks: the sections' items in order. */
  readonly items: ComposerCommandItem[];
  readonly unavailableDevices: ReadonlyArray<PacUnavailableDevice>;
  readonly isLoading: boolean;
  /** Remembers a pick for 最近, on this device only. */
  readonly noteUsed: (item: ComposerCommandItem) => void;
}

/**
 * The PAC @ picker: 最近 · 应用 · 电脑 · 文件 · 会话 · 输出. Files and typed session search come
 * from the upstream suggestions; devices, a bare-@ session list, earlier replies and 最近 are
 * added here. Outside PAC it hands the upstream items through untouched.
 */
export function usePacMentionPicker(input: {
  readonly composerTrigger: ComposerTrigger | null;
  readonly upstreamItems: ComposerCommandItem[];
  readonly upstreamIsLoading: boolean;
  readonly environmentId: EnvironmentId;
  readonly linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
  readonly activeThreadId: ThreadId | null;
  readonly gitCwd: string | null;
  readonly answeringQuestion: boolean;
  readonly themeWork?: boolean | undefined;
}): PacMentionPicker {
  const gt = useGT();
  const trigger = input.composerTrigger;
  const active =
    isPacProduct() && trigger !== null && trigger.kind === "path" && !input.answeringQuestion;
  const query = active ? trigger.query : "";
  const typed = query.trim().length > 0;

  const [recents, setRecents] = useState(() => readPacMentionRecents(localStorageOrNull()));

  // ── 电脑 ──
  const computers = usePacComputers();
  const identities = useEnvironmentIdentities();
  const link = usePacComputerLink(active ? input.environmentId : null);
  const computerMatches = active
    ? pacComputerMentionItems({
        current: computers.find((computer) => computer.environmentId === input.environmentId),
        devices: link.devices,
        canPinDeviceMention: link.state?.canPinDeviceMention === true,
        query,
        local: {
          label: gt({ context: "the device the PAC App runs on" })`This device`,
          description: gt`Local Agent`,
        },
        cloud: {
          label:
            identities.find((identity) => identity.environmentId === input.environmentId)?.label ??
            gt`This cloud computer`,
          description: gt`Cloud computer`,
        },
        describe: (device) => {
          const platform = pacPlatformLabel(device.os);
          const where = device.isLocal
            ? gt({ context: "the device the PAC App runs on" })`This device`
            : gt({ context: "computer status" })`Online`;
          return platform ? `${where} · ${platform}` : where;
        },
      })
    : null;

  // Other cloud computers, as upstream offers them (only where this computer can link them).
  const offersMachines = useAtomValue(offersLinkedEnvironmentsAtom(input.environmentId));
  const cloudComputerItems: ComposerCommandItem[] =
    active && offersMachines
      ? identities
          .filter(
            (identity) =>
              identity.environmentId !== input.environmentId &&
              matchesPacMentionQuery(query, identity.label),
          )
          .map((identity) => ({
            id: `environment:${identity.environmentId}`,
            type: "environment" as const,
            environmentId: identity.environmentId,
            machine: "server" as const,
            label: identity.label,
            description: gt`Cloud computer`,
          }))
      : [];

  // ── 应用 ──
  const appsComputer = pacThreadAppComputer(computers, input.environmentId, usePacWorkspaceId());
  const appsEnvironmentId = appsComputer?.environmentId ?? null;
  const hasApps = appsEnvironmentId !== null;
  const appsCache = useDesktopCache(active ? appsEnvironmentId : null);
  const installedApps = appsCache.apps;
  // Each @ reloads the list once, so an app installed a moment ago is there.
  const appsApi = usePacApiFor(active && hasApps ? appsEnvironmentId : null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the installed apps when an @ opens; the desktop cache holds them
  useEffect(() => {
    if (!active || appsApi === null || appsEnvironmentId === null) return;
    void reloadDesktopApps(appsApi, appsEnvironmentId);
  }, [active, appsApi, appsEnvironmentId]);
  const describeApp = (app: InstalledApp) => {
    switch (app.id) {
      case "pac.create-app":
        return gt`Create personal apps with UI & MCP`;
      case "pac.paper":
        return gt`Design canvas & UI mockups`;
      case "pac.board":
        return gt`Whiteboard & diagrams`;
      case "pac.docs":
        return gt`Documents`;
      case "pac.sheets":
        return gt`Spreadsheets`;
      case "pac.slides":
      case "custom.pac-slides":
        return gt`Presentations`;
      case "pac.calendar":
        return gt`Calendar & events`;
      default:
        return (
          app.manifest?.description?.trim() || gt({ context: "noun, @ picker result type" })`App`
        );
    }
  };
  // Most recently @-ed first.
  const appLastUsed = pacAppLastUsed(recents);
  // A cloud session's own VNC desktop, first among the apps. A Local Agent has none.
  const agentComputer =
    computerMatches?.here.id === PAC_HERE_MENTION_ID
      ? pacAgentComputerMentionItem(query, gt`Agent computer`, gt`Agent computer · VNC`)
      : null;
  const appItems: ComposerCommandItem[] = active
    ? pacAppMentionItems(installedApps, query, describeApp, appLastUsed)
    : [];
  if (agentComputer) appItems.unshift(agentComputer);
  const createApp = active
    ? pacCreateAppMentionItem(
        query,
        gt`Create app`,
        gt`Describe the app you want to build in this workspace.`,
      )
    : null;
  if (createApp) appItems.push(createApp);
  const themeLabel = gt({ context: "PAC Work command to design a theme" })`Create theme`;
  if (
    active &&
    input.themeWork &&
    matchesPacMentionQuery(query, themeLabel, "制作主题", "自定义主题", "create-theme")
  ) {
    appItems.push({
      id: "pac-theme:create",
      type: "pac-theme",
      label: themeLabel,
      description: gt`Create a PAC theme file in Work`,
    });
  }
  const appLookup =
    installedApps === undefined
      ? undefined
      : new Map(
          pacAppMentionItems(installedApps, "", describeApp).map(
            (item) => [item.appId, item] as const,
          ),
        );

  // ── 会话 ──
  const shells = useVisibleThreadShells(active && !typed);
  const threadItems: ComposerCommandItem[] = typed
    ? input.upstreamItems.filter((item) => item.type === "thread")
    : recentThreadMentionItems({
        shells,
        environmentId: input.environmentId,
        linkedEnvironments: input.linkedEnvironments,
        excludeThreadId: input.activeThreadId,
        limit: THREADS_SHOWN,
        describe: (machine) =>
          machine === undefined
            ? gt({ context: "noun, @ picker result type" })`Session`
            : gt`Session on ${{ machine }}`,
      });

  // ── 输出 ──
  const readsReplies = active && input.activeThreadId !== null;
  const turnItems = useThreadVisibleTurnItems(
    readsReplies && input.activeThreadId !== null
      ? { environmentId: input.environmentId, threadId: input.activeThreadId }
      : null,
  );
  const replies: PacMentionReply[] = [];
  for (const row of turnItems) {
    const item = row.item;
    if (item.type !== "assistant_message" || item.streaming || row.visibility !== "local") continue;
    replies.push({ messageId: item.messageId, text: item.text });
  }
  const outputItems: ComposerCommandItem[] =
    input.activeThreadId === null
      ? []
      : outputMentionItems({
          environmentId: input.environmentId,
          threadId: input.activeThreadId,
          replies,
          query,
          limit: OUTPUTS_SHOWN,
          description: gt`Earlier reply`,
        });

  // ── 文件 ──
  // File search keeps the previous response during a new query. Only offer selectable rows.
  const fileItems = input.upstreamItems.filter(
    (item) =>
      item.type === "path" &&
      isPathSuggestionCurrent(item.searchTarget, trigger, input.environmentId, input.gitCwd),
  );

  // ── 最近 ──
  const recentItems = usablePacMentionRecents({
    recents,
    environmentId: input.environmentId,
    cwd: input.gitCwd,
    query,
    linkedEnvironments: input.linkedEnvironments,
    excludeThreadId: input.activeThreadId,
    devices: computerMatches?.deviceLookup ?? new Map(),
    here: computerMatches?.here ?? null,
    createApp,
    agentComputer,
    ...(appLookup === undefined ? {} : { apps: appLookup }),
  });

  const { navigation, stepTab, items, sections } = usePickerCategories(
    isPacProduct() && !input.answeringQuestion ? trigger : null,
    input.upstreamItems,
    computerMatches
      ? {
          recent: recentItems,
          apps: appItems,
          devices: [...computerMatches.items, ...cloudComputerItems],
          files: fileItems,
          threads: threadItems,
          outputs: outputItems,
        }
      : null,
    computerMatches !== null && computerMatches.unavailable.length > 0,
  );
  return {
    active,
    navigation,
    stepTab,
    sections,
    items,
    unavailableDevices:
      computerMatches && (navigation.current === "all" || navigation.current === "devices")
        ? computerMatches.unavailable
        : [],
    isLoading:
      active &&
      items.length === 0 &&
      (input.upstreamIsLoading ||
        (link.loading && !computerMatches?.hasLinkedDevices) ||
        (hasApps && installedApps === undefined && !appsCache.appsError)),
    noteUsed: (item) => {
      if (!active || pacMentionTabOf(item) === null) return;
      const next = withPacMentionUsed(recents, item, Date.now());
      setRecents(next);
      writePacMentionRecents(localStorageOrNull(), next);
    },
  };
}
