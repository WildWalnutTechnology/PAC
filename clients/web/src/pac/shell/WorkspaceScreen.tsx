import { useRouterState } from "@tanstack/react-router";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { shownLocation, PAC_FULLSCREEN_PAGES, pacPageOfPath } from "../pages.logic";
import { PacNavigationBadges } from "./PacNavigationBadges";
import type { PacComputer } from "./workspaceSidebar.logic";

export type WorkspaceScreenTarget = {
  readonly environmentId: EnvironmentId;
  readonly computer: PacComputer;
} & (
  | { readonly kind: "cloud"; readonly threadRef?: ScopedThreadRef }
  | {
      readonly kind: "device";
      readonly deviceId: string;
      readonly slug?: string;
      readonly threadRef?: ScopedThreadRef;
    }
);

export function WorkspaceScreenLayout({ children }: { children: ReactNode }) {
  const fullscreen = useRouterState({
    select: (state) => {
      const page = pacPageOfPath(shownLocation(state).pathname)?.id;
      return page !== undefined && PAC_FULLSCREEN_PAGES.has(page);
    },
  });
  return fullscreen ? children : <PacNavigationBadges>{children}</PacNavigationBadges>;
}
