import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEffect } from "react";

import { usePreviewSession } from "~/components/preview/usePreviewSession";
import type { RightPanelSurface } from "~/rightPanelStore";
import { useThreadPopout } from "~/threadPopoutStore";
import { hostSidePreview, sidePreviewThreadIds } from "./sidePreview";

function SideSession({ source, panel }: { source: ScopedThreadRef; panel: ScopedThreadRef }) {
  usePreviewSession(source);
  const poppedOut = useThreadPopout(source) !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep server reveals routed to the visible workspace while its side chat is unmounted
  useEffect(
    () => (poppedOut ? undefined : hostSidePreview(source, panel)),
    [source, panel, poppedOut],
  );
  return null;
}

export function SidePreviewSessions({
  panel,
  surfaces,
}: {
  panel: ScopedThreadRef;
  surfaces: readonly RightPanelSurface[];
}) {
  return sidePreviewThreadIds(surfaces).map((id) => (
    <SideSession key={id} source={scopeThreadRef(panel.environmentId, id)} panel={panel} />
  ));
}
