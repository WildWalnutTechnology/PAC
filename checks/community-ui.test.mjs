import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";

import { pacPageOfPath, pacPageRedirect } from "../clients/web/src/pac/pages.logic.ts";
import {
  PAC_SETTINGS_NAV,
  resolvePacSettingsLocation,
} from "../clients/web/src/pac/settings/nav.logic.ts";

const src = new URL("../clients/web/src/", import.meta.url);
const read = (path) => readFileSync(new URL(path, src), "utf8");

test("pairing, session recovery and browser sign-out stay on the local server", () => {
  assert.match(read("routes/pair.tsx"), /webPairDestination\(window.location.hash\)/);
  const gate = read("pac/onboarding/PacAppGate.tsx");
  assert.match(gate, /WebGate authenticated=\{props.authenticated\}/);
  assert.doesNotMatch(gate, /PacAccountHost|PacFirstRun|MobileRegistration/);
  const web = read("pac/web/WebGate.tsx");
  assert.match(web, /watchWebSignOut\(\)/);
  assert.match(web, /resumableWebPath/);
  assert.doesNotMatch(web, /useOnboardingEntry|showGuide|firstVisit/);
  assert.match(read("pac/settings/GeneralPage.tsx"), /signOutWebComputer\(\)/);
  assert.match(
    read("pac/web/browserSession.ts"),
    /fetch\(WEB_ACCESS.logout,[\s\S]*credentials: "same-origin"/,
  );
});

test("stale account, managed device and remote screen links cannot open a controller", () => {
  const sections = PAC_SETTINGS_NAV.map((item) => item.id);
  for (const id of ["account", "device", "network", "hardware"]) {
    assert.ok(!sections.includes(id));
    assert.deepEqual(resolvePacSettingsLocation(id + "/old"), { section: "general", rest: "" });
  }
  for (const id of ["agents", "privacy", "workspace", "secrets"]) {
    assert.ok(sections.includes(id));
    assert.equal(resolvePacSettingsLocation(id).section, id);
  }
  for (const path of ["remote/old", "computers", "desktop/devices", "onboarding"]) {
    assert.equal(pacPageRedirect(pacPageOfPath("/pac/" + path)), "desktop");
  }
  assert.equal(pacPageRedirect(pacPageOfPath("/pac/files")), null);
  assert.match(read("pac/settings/PrivacyPage.tsx"), /appAnalytics.enable\(value\)/);
  assert.doesNotMatch(
    read("pac/settings/NotificationsPage.tsx"),
    /Subscription ending|PAC account/,
  );
  assert.doesNotMatch(
    read("pac/shell/PacIconRail.tsx"),
    /PacAccountMenu|data-pac-computers-button/,
  );
});

test("desktop preserves installed apps, browser, terminal and files while ignoring saved remote tabs", async (t) => {
  // Vite normally resolves extensionless TS imports and supplies the locale at runtime.
  const resolver = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "./messages" && context.parentURL.endsWith("/pac/appNames.ts")) {
        return {
          shortCircuit: true,
          url: 'data:text/javascript,export const m = () => "Calendar"',
        };
      }
      if (specifier.startsWith(".") && existsSync(new URL(specifier + ".ts", context.parentURL))) {
        return next(specifier + ".ts");
      }
      return next(specifier);
    },
  });
  t.after(() => resolver.deregister());
  const { buildDesktopIcons, buildDesktopTabs } =
    await import("../clients/web/src/pac/desktop/desktop.logic.ts");
  const apps = ["board", "calendar", "docs", "sheets"].map((name) => {
    const manifest = JSON.parse(
      readFileSync(new URL("../aco/apps/" + name + "/pac-app.json", import.meta.url), "utf8"),
    );
    return { id: manifest.id, title: name, kind: "docker", manifest };
  });
  const remote = ["pac.computer", "pac.network", "pac.devices", "@pac/device-control"];
  const icons = remote.map((appId, order) => ({ appId, order }));
  const ids = buildDesktopIcons({ icons, apps }).map(({ id }) => id);
  for (const id of ["pac.files", "pac.terminal", "pac.browser", ...apps.map((app) => app.id)]) {
    assert.ok(ids.includes(id), id);
  }
  for (const id of remote) assert.ok(!ids.includes(id), id);
  const windows = [...remote, "pac.terminal"].map((appId) => ({
    appId,
    windowId: appId,
    title: appId,
  }));
  assert.deepEqual(
    buildDesktopTabs(windows).map((tab) => tab.appId),
    ["pac.terminal"],
  );
});

test("preview and chat panels retain the browser without loading device mirroring", async () => {
  const preview = read("components/preview/ThreadPreviewMiniPlayer.tsx");
  assert.match(preview, /<BrowserMiniPlayer/);
  assert.doesNotMatch(preview, /DeviceStreamView|DeviceMiniPlayer/);
  assert.doesNotMatch(read("components/chat/RightPanelSurfaceContent.tsx"), /DevicePanel/);
  assert.doesNotMatch(read("components/RightPanelTabs.tsx"), /onAddDevice/);
  const stream = await import("../t3/packages/client-runtime/src/device/stream.ts");
  assert.deepEqual(Object.keys(stream), []);
});

test("the renderer and client runtime have no WebRTC assistance or VNC client", () => {
  for (const directory of [src, new URL("../t3/packages/client-runtime/src/", import.meta.url)]) {
    for (const file of readdirSync(directory, { recursive: true })) {
      if (!/\.tsx?$/.test(file)) continue;
      assert.doesNotMatch(
        readFileSync(new URL(file, directory), "utf8"),
        /RTCPeerConnection|RTCIceCandidate|RTCDataChannel|RTCSessionDescription|import\(["']@novnc|remoteAssistancePeer/,
        file,
      );
    }
  }
});
