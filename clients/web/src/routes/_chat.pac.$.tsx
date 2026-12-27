import { validateSettingsScopeSearch } from "../components/settings/settingsScope";
import { EnvironmentId } from "@t3tools/contracts";
import { isPacScreenOpenId } from "@t3tools/pac-contracts";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { PacPage, preloadPacPage } from "../pac/pages";
import { pacPageRedirect, resolvePacPage } from "../pac/pages.logic";
import { isPacProduct } from "../pac/product";
import { PAC_COMPACT_QUERY } from "../pac/shell/pacPhone";
import { isPacSpaceEnabled } from "../pac/spaceFeature";
import { scopeListSearch } from "../pac/workspace/pagePanels"; // PAC: keep folder and Space history on its computer.

/** PAC pages: /pac/<page>/<subpath>. Pages register in src/pac/pages.tsx, not here. */
export const Route = createFileRoute("/_chat/pac/$")({
  search: { middlewares: [scopeListSearch] },
  validateSearch: (
    raw: Record<string, unknown>,
  ): {
    project?: string | undefined;
    machine?: string | undefined;
    checkout?: string | undefined;
    instanceId?: string | undefined;
    spaceProject?: string;
    spaceView?: "changes" | "issues" | "review";
    spaceCollection?: "all" | "shared" | "mine";
    spaceSearch?: boolean;
    spaceInvite?: boolean | undefined;
    environmentId?: EnvironmentId | undefined;
    screenOpen?: string;
    screenTarget?: string;
    remoteAction?: string;
    title?: string | undefined;
    target?: string | undefined;
    name?: string | undefined;
  } => ({
    ...validateSettingsScopeSearch(raw),
    ...(typeof raw.instanceId === "string" ? { instanceId: raw.instanceId } : {}),
    ...(raw.spaceView === "changes" || raw.spaceView === "issues" || raw.spaceView === "review"
      ? { spaceView: raw.spaceView }
      : {}),
    ...(typeof raw.spaceProject === "string" ? { spaceProject: raw.spaceProject } : {}),
    ...(raw.spaceCollection === "all" ||
    raw.spaceCollection === "shared" ||
    raw.spaceCollection === "mine"
      ? { spaceCollection: raw.spaceCollection }
      : {}),
    ...(raw.spaceSearch === true ? { spaceSearch: true } : {}),
    ...(raw.spaceInvite === true || raw.spaceInvite === "true" ? { spaceInvite: true } : {}),
    ...(typeof raw.environmentId === "string" && raw.environmentId
      ? { environmentId: EnvironmentId.make(raw.environmentId) }
      : {}),
    ...(typeof raw.title === "string" && raw.title ? { title: raw.title } : {}),
    ...(isPacScreenOpenId(raw.screenOpen) ? { screenOpen: raw.screenOpen } : {}),
    ...(raw.screenTarget === undefined
      ? {}
      : { screenTarget: typeof raw.screenTarget === "string" ? raw.screenTarget : "" }),
    ...(raw.remoteAction === undefined
      ? {}
      : { remoteAction: typeof raw.remoteAction === "string" ? raw.remoteAction : "" }),
    ...(typeof raw.target === "string" && raw.target ? { target: raw.target } : {}),
    ...(typeof raw.name === "string" && raw.name ? { name: raw.name } : {}),
  }),
  beforeLoad: ({ params }) => {
    const location = resolvePacPage(params._splat ?? "");
    if (!isPacProduct() || location === null || (location.id === "space" && !isPacSpaceEnabled())) {
      throw redirect({ to: "/", replace: true });
    }
    if (
      location.id === "settings" &&
      !location.subpath &&
      typeof window !== "undefined" &&
      (window.__pacFormFactor === "phone" || window.matchMedia(PAC_COMPACT_QUERY).matches)
    )
      return;
    const target = pacPageRedirect(location);
    if (target !== null) {
      throw redirect({ to: "/pac/$", params: { _splat: target }, replace: true });
    }
    // PAC: let the phone's home module load alongside the route. This only
    // prepares the view. The account gate still owns access to the computer.
    if (
      location.id === "desktop" &&
      typeof window !== "undefined" &&
      window.__pacFormFactor === "phone"
    ) {
      void preloadPacPage("desktop");
    }
  },
  component: PacPageRoute,
});

function PacPageRoute() {
  const { _splat } = Route.useParams();
  const location = resolvePacPage(_splat ?? "");
  if (location === null || (location.id === "space" && !isPacSpaceEnabled())) return null;
  return <PacPage id={location.id} subpath={location.subpath} />;
}
