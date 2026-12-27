import { Navigate, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { PacPageFrame, PacPageMessage } from "../PacPageFrame";
import type { PacPageProps } from "../pages";
import { pacPagePath } from "../pages.logic";
import { PhoneRemoteControl } from "../touch/PhoneRemoteControl";
import { usePaperTouch } from "../shell/pacPhone";
import { isLibrarySection } from "../touch/navigation";
import { DuoOverview } from "../touch/DuoWorkspace";
import { useDuoLayout } from "../touch/useDuoLayout";
import { TouchLibrary } from "../touch/TouchLibrary";
import { selectPacComputer, usePacApi, usePacComputer } from "../usePacApi";
import { useConnectionReadout } from "./ConnectionReadout";
import { type DesktopPresentation, DesktopSessionSlot } from "./DesktopSessions";
import { DesktopView } from "./DesktopView";
import { PAC_APP_IDS } from "./desktop.logic";
import { desktopWindowIdentity, useDesktopStore } from "./desktopStore";
export { DesktopHeader } from "./DesktopHeader";

/** 06 桌面 (/pac/desktop): the current computer's desktop, full width, no column. */
type DesktopProps = PacPageProps &
  DesktopPresentation & { embedded?: boolean; miniature?: boolean };

export function DesktopPage(props: DesktopProps) {
  const { computer } = usePacComputer();
  const touch = usePaperTouch();
  const duo = useDuoLayout();
  if (!props.embedded && !props.miniature && props.subpath === "apps") {
    return <Navigate to={pacPagePath("create")} replace />;
  }
  if (touch && computer && !props.embedded && !props.miniature && props.subpath === "devices") {
    return (
      <PacPageFrame>
        <PhoneRemoteControl key={computer.environmentId} computer={computer} />
      </PacPageFrame>
    );
  }
  if (touch && !props.embedded && !props.miniature && isLibrarySection(props.subpath)) {
    if (duo)
      return duo.split ? (
        <PacPageFrame>
          <DuoOverview />
        </PacPageFrame>
      ) : null;
    return (
      <PacPageFrame>
        <TouchLibrary section={props.subpath} />
      </PacPageFrame>
    );
  }
  if (!computer || props.subpath === "snapshot") return <DesktopContents {...props} />;
  const place = props.miniature ? "thumbnail" : props.embedded ? "panel" : "page";
  const slot = (
    <DesktopSessionSlot
      id={computer.environmentId}
      place={place}
      thread={props.thread}
      appTab={props.appTab}
      fallback={<DesktopContents {...props} />}
    />
  );
  return place === "page" ? <PacPageFrame>{slot}</PacPageFrame> : slot;
}

export function DesktopContents({
  subpath,
  embedded = false,
  miniature = false,
  parked = false,
  thread,
  appTab,
}: DesktopProps & { parked?: boolean }) {
  const gt = useGT();
  const router = useRouter();
  const { computer } = usePacComputer();
  const api = usePacApi();
  const snapshot = subpath === "snapshot";
  const networkVisible = useDesktopStore(
    (state) =>
      computer &&
      state.byComputer[computer.environmentId]?.stack.includes(
        desktopWindowIdentity({ appId: PAC_APP_IDS.network }),
      ),
  );
  const readout = useConnectionReadout(
    parked ? null : computer,
    !!networkVisible && !snapshot && !miniature,
    snapshot,
  );
  if (computer === null) {
    return (
      <PacPageFrame nativeCaption="always">
        <PacPageMessage
          title={gt`No computer yet`}
          detail={gt`Computers you add to your account show up here.`}
        />
      </PacPageFrame>
    );
  }
  const desktop = (
    <DesktopView
      key={`${computer.environmentId}:${subpath}`}
      miniature={miniature}
      parked={parked}
      thread={thread}
      appTab={appTab}
      embedded={embedded}
      snapshot={snapshot}
      api={computer.status === "online" ? api : null}
      connectingApi={computer.status === "connecting" ? api : null}
      computerKey={computer.environmentId}
      environmentId={computer.environmentId}
      computerLabel={computer.label}
      readout={readout}
      onOpenMemory={() => {
        if (embedded) selectPacComputer(computer.environmentId);
        void router.navigate({ to: pacPagePath("memory") });
      }}
    />
  );
  return snapshot && !embedded ? <PacPageFrame>{desktop}</PacPageFrame> : desktop;
}
