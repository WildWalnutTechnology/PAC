import type {
  PreviewAutomationNavigateInput,
  PreviewAutomationOpenInput,
  PreviewAutomationRequest,
} from "@t3tools/contracts";
import {
  installPacDevLinks,
  pacPreviewSplitsBrowsers,
  pacPreviewStartsInDevBrowser,
  withPacDevBrowserControl,
} from "@t3tools/pac-aco-runtime/computer/previewBrowser.ts";
import { isDevBrowserAuthCallback, isDevBrowserUrl } from "@t3tools/pac-contracts";
import { normalizePreviewUrl } from "@t3tools/shared/preview";

import type { PreviewManager } from "../preview/Manager.ts";
import type { ServerTab } from "../preview/ServerBrowser.ts";
import { devPreviewUrlError } from "./devPreviewUrl.ts";

export function pacPreviewTarget(
  request: PreviewAutomationRequest,
  resolveNavigationUrl: (input: PreviewAutomationNavigateInput) => string,
) {
  const open =
    request.operation === "open" ? (request.input as PreviewAutomationOpenInput) : undefined;
  const navigation =
    request.operation === "navigate"
      ? (request.input as PreviewAutomationNavigateInput & { browser?: "chrome" })
      : undefined;
  const url = navigation
    ? resolveNavigationUrl(navigation)
    : open?.url && normalizePreviewUrl(open.url);
  const invalid = devPreviewUrlError(url);
  if (invalid) throw invalid;
  return {
    threadId: request.threadId,
    url,
    browser:
      open?.browser ??
      (navigation?.target?.kind === "environment-port" ? navigation.browser : undefined),
    pinned: request.tabIdExplicit === true || navigation !== undefined,
    newTab: open?.reuseExistingTab === false,
  };
}

/** A link creates a sibling, never repurposes the opener or another session's tab. */
export function makePacPreviewLinks(
  open: (input: Parameters<PreviewManager["Service"]["open"]>[0]) => Promise<unknown>,
) {
  const follow = async (tab: ServerTab, url: string) => {
    const { threadId, control } = tab;
    const { generation, agentId, controller } = control;
    const agent = controller === null && (agentId !== null || tab.agentOperating);
    if (!(await pacPreviewStartsInDevBrowser(threadId, url))) return;
    const openSibling = async () => {
      if (tab.closing || tab.page.isClosed() || generation !== control.generation) return;
      await open({
        threadId,
        url,
        runtime: "server",
        reveal: true,
        pacDesktop: { id: undefined },
        openerTabId: tab.tabId,
        colorScheme: tab.colorScheme,
        ...(tab.profileId === undefined ? {} : { profileId: tab.profileId }),
        ...(agentId === null ? {} : { automationOwner: agentId }),
      });
    };
    if (agent) await withPacDevBrowserControl(threadId, openSibling, "open", false);
    else await openSibling();
  };
  return {
    install: async (tab: ServerTab) => {
      if (pacPreviewSplitsBrowsers(tab.pacBotDesktop))
        await installPacDevLinks(tab.cdp, (url) => follow(tab, url));
    },
    navigate: async (tab: ServerTab, url: string) => {
      if (devPreviewUrlError(url)) return true;
      if (
        !pacPreviewSplitsBrowsers(tab.pacBotDesktop) ||
        !isDevBrowserUrl(url) ||
        isDevBrowserAuthCallback(url)
      )
        return false;
      await follow(tab, url);
      return true;
    },
  };
}
