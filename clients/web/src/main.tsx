import "./i18n/initializeI18n";
import React from "react";
import ReactDOM from "react-dom/client";

import "@fontsource-variable/inter";
import "./index.css";

import { trackKeyboardLayout } from "@t3tools/shared/keyboardLayout";
import { hasCloudPublicConfig, resolveCloudPublicConfig } from "./cloud/publicConfig";
import { isElectron } from "./env";
import { startAppServices } from "./appInit";
import { AppRoot } from "./AppRoot";
import { whenLocaleReady } from "./i18n/runtime";
import { chunkLoadState } from "./lib/chunkReloadGuard";
import { isPacProduct, isPacWeb } from "./pac/product";
import { prepareWebEntry } from "./pac/web/navigation";
import { installPacScrolling } from "./pac/scroll";
import { retainPacBoot } from "./pac/onboarding/pacBootHandoff";

// PAC: scope the Paper design system to every PAC route and portal.
if (isPacProduct()) {
  document.documentElement.dataset.pacProduct = "";
  const stopPacScrolling = installPacScrolling();
  import.meta.hot?.dispose(stopPacScrolling);
}

const stopTrackingKeyboardLayout = trackKeyboardLayout();
import.meta.hot?.dispose(stopTrackingKeyboardLayout);

// PAC: resolve ACO browser shortcuts before the router reads the initial address.
if (isPacWeb()) prepareWebEntry();
const router = startAppServices();

const cloudConfig = resolveCloudPublicConfig();
const { clerkPublishableKey } = cloudConfig;

const app = <AppRoot router={router} />;

// Split by runtime to keep Clerk out of local startup and clerk-js out of browser builds.
const managedAuthShellModule = hasCloudPublicConfig(cloudConfig)
  ? isElectron
    ? import("./components/clerk/ElectronManagedAuthShell")
    : import("./components/clerk/BrowserManagedAuthShell")
  : null;

const initialRouteLoad = router.load();
if (isElectron) {
  // Preload the /_chat route chunk while Electron's root auth check waits on the local server.
  const chatRoute = router.routesById["/_chat"];
  const { matchedRoutes } = router.getMatchedRoutes(router.state.location.pathname);
  if (matchedRoutes.includes(chatRoute)) {
    void router.loadRouteChunk(chatRoute)?.catch(() => undefined);
  }
}

export const startup = Promise.all([
  managedAuthShellModule?.then((module) => module.default) ?? null,
  // Chained so settings have usually hydrated; English resolves without a chunk load.
  initialRouteLoad.then(whenLocaleReady),
])
  .then(([ManagedAuthShell]) => {
    // Route chunk failures resolve router.load() and surface later through the error boundary.
    // PAC: bootstrap shows the recovery page if the reload has to wait for the server.
    if (chunkLoadState.reloadScheduled) throw chunkLoadState.error;
    const root = document.getElementById("root") as HTMLElement;
    const reactRoot = ReactDOM.createRoot(root);
    // PAC: keep the HTML boot shell through the first renderer paint.
    retainPacBoot(root);
    reactRoot.render(
      <React.StrictMode>
        {ManagedAuthShell && clerkPublishableKey ? (
          <ManagedAuthShell publishableKey={clerkPublishableKey}>{app}</ManagedAuthShell>
        ) : (
          app
        )}
      </React.StrictMode>,
    );
  })
  .catch((error: unknown) => {
    if (chunkLoadState.reloadScheduled) throw chunkLoadState.error; // PAC
    throw error;
  });
