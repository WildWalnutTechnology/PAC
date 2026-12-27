// PAC: finish browser sign-in on the requested computer page.
import { isPacProduct, isPacWeb } from "../pac/product";
import { webPairDestination } from "../pac/web/navigation";
import { ChatLoadingLogo } from "../pac/chat/ChatLoadingLogo";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";

import {
  HostedPairingRouteSurface,
  PairingPendingSurface,
  PairingRouteSurface,
} from "../components/auth/PairingRouteSurface";

export const Route = createFileRoute("/pair")({
  beforeLoad: async ({ context }) => {
    const { authGateState } = context;
    if (isPacWeb() && authGateState.status === "authenticated") {
      throw redirect({
        href: webPairDestination(window.location.hash),
        reloadDocument: true,
        replace: true,
      });
    }
    if (authGateState.status === "hosted-pairing") {
      // PAC: discard links for other backends without submitting their token to this computer.
      if (isPacProduct()) throw redirect({ href: "/", reloadDocument: true, replace: true });
      return {
        authGateState,
      };
    }

    if (
      authGateState.status === "authenticated" ||
      authGateState.status === "hosted-static" ||
      authGateState.status === "guest"
    ) {
      throw redirect({ to: "/", replace: true });
    }
    return {
      authGateState,
    };
  },
  component: PairRouteView,
  pendingComponent: PairRoutePendingView,
});

function PairRouteView() {
  const router = useRouter();
  const { authGateState } = Route.useRouteContext();

  if (!authGateState) {
    return null;
  }

  if (authGateState.status === "hosted-pairing") {
    return <HostedPairingRouteSurface />;
  }

  return (
    <PairingRouteSurface
      auth={authGateState.auth}
      onAuthenticated={() => {
        // Recreate the connection so WebSocket and cached scopes use the new pairing cookie.
        // PAC: reload on the selected page with the new session, never the one-time credential.
        if (isPacWeb()) {
          window.location.replace(webPairDestination(window.location.hash));
          return;
        }
        router.history.replace("/");
        router.history.flush();
        window.location.reload();
      }}
      {...(authGateState.errorMessage ? { initialErrorMessage: authGateState.errorMessage } : {})}
    />
  );
}

function PairRoutePendingView() {
  return isPacProduct() ? <ChatLoadingLogo /> : <PairingPendingSurface />;
}
