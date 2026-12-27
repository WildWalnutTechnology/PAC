import { withAppName } from "../appNames";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { PAC_APP_MENTION_KIND, PAC_CREATE_APP_ID, pacAppMentionId } from "@t3tools/pac-contracts";
import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { LayoutGridIcon, LibraryBigIcon, PuzzleIcon } from "lucide-react";
import { useEffect, type ReactNode } from "react";

import { ComposerControl } from "~/components/chat/ComposerControl";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { readComposerDraftPrompt, useComposerDraftStore, type DraftId } from "~/composerDraftStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { hasCreateAppMention } from "../create/appDraft";
import { attachCreateApp } from "../create/useCreateAppWorkspace";
import { reloadDesktopApps, useDesktopCache } from "../desktop/desktopStore";
import { CREATE_APP_ICON_ID } from "../desktop/desktop.logic";
import { DesktopGlyph, useEntryTitle } from "../desktop/glyphs";
import { pacAppHasMcp } from "../mention/mentionPicker.logic";
import { pacPagePath } from "../pages.logic";
import { usePacApiFor } from "../usePacApi";
import { usePacWorkspaceId } from "../workspaceScope";
import { pacThreadAppComputer } from "./computers.logic";
import { usePacComputers } from "./useComputers";
import { DraftGreeting } from "./DraftGreetingText";

export function PacDraftHero({
  isChat,
  draftId,
}: {
  readonly isChat: boolean;
  readonly draftId?: DraftId | null | undefined;
}) {
  const gt = useGT();
  const creatingApp = useComposerDraftStore((store) =>
    draftId ? hasCreateAppMention(store.getComposerDraft(draftId)?.prompt ?? "") : false,
  );
  return (
    <header data-pac-draft-welcome className="chat-composer-lane">
      <h1 className="px-2 text-center text-2xl leading-tight font-normal wrap-anywhere text-foreground sm:text-3xl">
        {creatingApp ? gt`What app would you like to build?` : <DraftGreeting isChat={isChat} />}
      </h1>
      {creatingApp ? (
        <p className="mt-2 px-4 text-sm text-muted-foreground">
          {gt`Try “Make a reading log that shows how much I read each week.”`}
        </p>
      ) : null}
    </header>
  );
}

export function PacDraftShelf({
  children,
  draftId,
  environmentId,
  threadRef,
}: {
  readonly children: ReactNode;
  readonly draftId?: DraftId | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly threadRef?: ScopedThreadRef | null | undefined;
}) {
  const router = useRouter();
  const gt = useGT();
  const titleOf = useEntryTitle();
  const cloudComputer = pacThreadAppComputer(
    usePacComputers(),
    environmentId ?? threadRef?.environmentId,
    usePacWorkspaceId(),
  );
  const appEnvId = cloudComputer?.environmentId ?? null;
  const api = usePacApiFor(appEnvId);
  const cache = useDesktopCache(appEnvId);
  const mcpApps = (cache.apps ?? []).filter(pacAppHasMcp).map(withAppName);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- warm installed apps list for the draft Apps picker
  useEffect(() => {
    if (api && appEnvId && cache.apps === undefined) {
      void reloadDesktopApps(api, appEnvId);
    }
  }, [api, appEnvId, cache.apps]);

  const attachAppToDraft = (appId: string, title: string) => {
    const contextId = pacAppMentionId(appId);
    if (draftId && contextId) {
      const store = useComposerDraftStore.getState();
      const current = readComposerDraftPrompt(draftId) ?? "";
      const ref = formatInlineContextReference({
        kind: PAC_APP_MENTION_KIND,
        contextId,
        label: title,
      });
      if (!current.includes(contextId)) {
        const next = current.trim().length > 0 ? `${ref} ${current}` : `${ref} `;
        store.setPrompt(draftId, next);
      }
    }
    if (threadRef && appEnvId) {
      useRightPanelStore.getState().openPacApp(threadRef, { appId, title });
    } else {
      void router.navigate({ to: pacPagePath("desktop") });
    }
  };

  const appsLabel = gt`Apps`;
  const filesLabel = gt({ context: "PAC section name" })`Files`;
  const pluginsLabel = gt`Plugins`;
  const createAppItem = draftId ? (
    <MenuItem onClick={() => attachCreateApp(draftId, gt`Create app`)}>
      <DesktopGlyph kind="create-app" appId={PAC_CREATE_APP_ID} size={18} />
      {gt`Create app`}
    </MenuItem>
  ) : null;

  return (
    <div data-pac-draft-context>
      {children}
      <Menu>
        <MenuTrigger render={<ComposerControl />} title={appsLabel}>
          <LayoutGridIcon />
          <span>{appsLabel}</span>
        </MenuTrigger>
        <MenuPopup align="start">
          {createAppItem}
          {mcpApps.length > 0 ? (
            <>
              {mcpApps.map((app) => (
                <MenuItem key={app.id} onClick={() => attachAppToDraft(app.id, app.title)}>
                  <DesktopGlyph kind="app" appId={app.id} icon={app.icon} size={18} />
                  <span className="min-w-0 flex-1 truncate">{app.title}</span>
                </MenuItem>
              ))}
              <MenuSeparator />
            </>
          ) : null}
          <MenuItem
            onClick={() => {
              const createTitle = titleOf("create-app", null);
              if (draftId) {
                const store = useComposerDraftStore.getState();
                const current = readComposerDraftPrompt(draftId) ?? "";
                if (!current.trimStart().startsWith("/create-app")) {
                  store.setPrompt(
                    draftId,
                    current.trim().length > 0 ? `/create-app ${current}` : "/create-app ",
                  );
                }
              }
              if (threadRef) {
                useRightPanelStore.getState().openPacApp(threadRef, {
                  appId: CREATE_APP_ICON_ID,
                  title: createTitle,
                });
              } else {
                void router.navigate({ to: pacPagePath("create") });
              }
            }}
          >
            <DesktopGlyph kind="create-app" appId={CREATE_APP_ICON_ID} size={18} />
            <span className="min-w-0 flex-1 truncate">{gt`Create App`}</span>
          </MenuItem>
          <MenuItem onClick={() => void router.navigate({ to: pacPagePath("desktop") })}>
            {gt`Open Desktop & Spaces`}
          </MenuItem>
        </MenuPopup>
      </Menu>
      <ComposerControl
        title={filesLabel}
        onClick={() => void router.navigate({ to: pacPagePath("files") })}
      >
        <LibraryBigIcon />
        <span>{filesLabel}</span>
      </ComposerControl>
      <Menu>
        <MenuTrigger render={<ComposerControl />} title={pluginsLabel}>
          <PuzzleIcon />
          <span>{pluginsLabel}</span>
        </MenuTrigger>
        <MenuPopup align="start">
          {createAppItem}
          <MenuItem
            onClick={() => void router.navigate({ to: pacPagePath("memory", "connectors") })}
          >
            {gt`Connectors`}
          </MenuItem>
          <MenuItem onClick={() => void router.navigate({ to: pacPagePath("memory", "skills") })}>
            {gt({ context: "PAC settings section" })`Skills`}
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}
