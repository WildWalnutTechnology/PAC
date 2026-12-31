import { appUsage } from "../analytics";
import { expandCreateAppPrompt } from "../workspace/createAppCommand.logic";
import type { InstalledApp } from "@t3tools/pac-contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { toastManager } from "~/components/ui/toast";
import { ensureLocalApi } from "~/localApi";
import { PacPageColumn, PacPageFrame, PacPageMessage } from "../PacPageFrame";
import { AppCenter } from "../desktop/AppCenter";
import {
  openDesktopWindow,
  updateDesktop,
  useDesktopCache,
  useDesktopSync,
} from "../desktop/desktopStore";
import { pacPagePath } from "../pages.logic";
import { pacApiFor, usePacApi, usePacComputer } from "../usePacApi";
import { usePacStartNewSession } from "../workspace/useStartNewSession";

export function CreateAppPage() {
  const gt = useGT();
  const router = useRouter();
  const api = usePacApi();
  const { computer } = usePacComputer();
  const startNewSession = usePacStartNewSession();
  const key = computer?.environmentId ?? null;
  const cache = useDesktopCache(key);
  // Reuse the rail's live desktop feed and follow app changes while the catalog is visible.
  const { reloadApps } = useDesktopSync(api, key);

  const createWithAgent = (idea: string) => {
    appUsage(key).action("app_create_requested");
    const trimmed = idea.trim();
    const prompt = trimmed
      ? expandCreateAppPrompt(trimmed)
      : gt`Help me plan and start building a personal app for PAC with MCP tools and a live interface. Use the ${{ skill: "pac-create-app" }} skill and work in ${{ path: "~/pac-apps/" }} on my cloud computer.`;
    startWithPrompt(prompt);
  };

  const startWithPrompt = (prompt: string) => {
    const visit = router.history.location;
    void startNewSession.start({ prompt }).then((opened) => {
      if (!opened && router.history.location === visit) void router.navigate({ to: "/" });
    });
  };

  const openApp = (app: InstalledApp) => {
    if (key === null) return;
    const url = app.kind === "link" ? app.manifest?.link?.url : undefined;
    if (url) {
      appUsage(key, app.id).action("app_link_requested");
      void ensureLocalApi().shell.openExternal(url);
      return;
    }
    void openDesktopWindow({ api, key, appId: app.id, title: app.title })
      .then(() => router.navigate({ to: pacPagePath("desktop") }))
      .catch((error: unknown) =>
        toastManager.add({
          type: "error",
          title: gt`Could not open ${{ name: app.title }}`,
          description: String(error),
        }),
      );
  };

  const title = gt`Applications`;
  if (key === null) {
    return (
      <PacPageFrame
        column={<PacPageColumn title={title} toolbarSearch={{ label: gt`Search apps` }} />}
      >
        <PacPageMessage title={gt`No computer yet`} />
      </PacPageFrame>
    );
  }

  return (
    <AppCenter
      title={title}
      environmentId={key}
      api={api}
      getApi={() => pacApiFor(key)}
      computerLabel={computer?.label ?? null}
      apps={cache.apps ?? []}
      appsPending={api !== null && cache.apps === undefined}
      appsError={cache.appsError ?? null}
      section={cache.appCenterSection ?? "discover"}
      onSection={(section) =>
        updateDesktop(key, (current) => ({ ...current, appCenterSection: section }))
      }
      selectedId={cache.appCenterSelectedId ?? null}
      onSelect={(appId) =>
        updateDesktop(key, (current) => ({ ...current, appCenterSelectedId: appId }))
      }
      onOpenApp={openApp}
      onCreateWithAgent={createWithAgent}
      onIterateWithAgent={(app) => {
        appUsage(key, app.id).action("app_edit_requested");
        startWithPrompt(
          gt`Continue editing the existing app “${{ name: app.title }}” (${{ id: app.id }}).`,
        );
      }}
      onChanged={reloadApps}
    />
  );
}
