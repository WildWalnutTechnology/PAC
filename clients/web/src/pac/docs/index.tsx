import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { Button } from "~/components/ui/button";
import { PacPageFrame, PacPageMessage } from "../PacPageFrame";
import { PacDocsSkeleton } from "../PacSkeletons";
import { DOCS_SHORT_NAME } from "../appNames";
import { DesktopSessionSlot } from "../desktop/DesktopSessions";
import { AppWindow } from "../desktop/AppWindow";
import { updateDesktop } from "../desktop/desktopStore";
import { pacPagePath } from "../pages.logic";
import { usePacApiFor, usePacComputer } from "../usePacApi";

const DOCS_APP_ID = "pac.docs";

export function DocsPage() {
  const gt = useGT();
  const { computer } = usePacComputer();
  return (
    <PacPageFrame nativeCaption="always" className="pac-docs-page bg-sidebar">
      {computer ? (
        <DesktopSessionSlot
          id={computer.environmentId}
          place="page"
          surface="docs"
          fallback={<DocsContents visible />}
        />
      ) : (
        <PacPageMessage title={gt`No computer yet`} />
      )}
    </PacPageFrame>
  );
}

export function DocsContents({ visible }: { visible: boolean }) {
  const gt = useGT();
  const router = useRouter();
  const { computer } = usePacComputer();
  const api = usePacApiFor(computer?.environmentId ?? null);
  const showDocsInApplications = () => {
    if (!computer) return;
    updateDesktop(computer.environmentId, (current) => ({
      ...current,
      appCenterRequested: false,
      appCenterSection: "discover",
      appCenterSelectedId: DOCS_APP_ID,
    }));
    void router.navigate({ to: pacPagePath("create") });
  };
  if (!computer) return null;
  return (
    <AppWindow
      key={computer.environmentId}
      api={computer.status === "online" ? api : null}
      appId={DOCS_APP_ID}
      title={DOCS_SHORT_NAME}
      visible={visible}
      preloadOnly={!visible}
      retryUnreadyOnShow
      loadingFallback={<PacDocsSkeleton />}
      notInstalledFallback={
        <PacPageMessage
          title={DOCS_SHORT_NAME}
          detail={gt`Not installed`}
          action={
            <Button variant="outline" size="sm" onClick={showDocsInApplications}>
              {gt`Applications`}
            </Button>
          }
        />
      }
    />
  );
}
