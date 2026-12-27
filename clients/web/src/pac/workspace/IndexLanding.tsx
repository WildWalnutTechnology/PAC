import { Navigate, useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";

import { SidebarInset } from "~/components/ui/sidebar";
import { useAllEnvironmentShellsBootstrapped } from "~/state/entities";

import { usePaperTouch } from "../shell/pacPhone";
import { ChatLoadingLogo } from "../chat/ChatLoadingLogo";
import { isPacWeb } from "../product";

import { usePacStartNewSession } from "./useStartNewSession";

/**
 * The PAC home: opens an unattached new session. `fallback` is upstream's landing (a draft in
 * the most recent project), used when no computer offers a scratch folder.
 */
export function PacIndexLanding(props: { readonly fallback: ReactNode }) {
  const touch = usePaperTouch();
  // The ACO browser entry already maps home to /pac/desktop. Its internal
  // index is the new chat destination, including visits through /chat.
  return touch && !isPacWeb() ? (
    <Navigate to="/pac/$" params={{ _splat: "desktop" }} replace />
  ) : (
    <PacSessionLanding {...props} />
  );
}

function PacSessionLanding(props: { readonly fallback: ReactNode }) {
  const { start, target } = usePacStartNewSession();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const router = useRouter();
  const isStillOnIndex = useEffectEvent(() => router.latestLocation.pathname === "/");
  const startSession = useEffectEvent(() => start({ replace: true }));
  const startedRef = useRef(false);
  const [failed, setFailed] = useState(false);
  const targetId = target();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the unattached draft and navigates to it once a computer offers a scratch folder
  useEffect(() => {
    if (startedRef.current || targetId === null || !isStillOnIndex()) return;
    startedRef.current = true;
    const visit = router.history.location;
    void startSession().then((started) => {
      if (!started && router.history.location === visit) setFailed(true);
    });
  }, [router, targetId]);

  // A computer that is still connecting may yet offer a scratch folder, so wait for bootstrap.
  const useFallback = failed || (targetId === null && bootstrapped);
  if (useFallback) return props.fallback;
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      <ChatLoadingLogo />
    </SidebarInset>
  );
}
