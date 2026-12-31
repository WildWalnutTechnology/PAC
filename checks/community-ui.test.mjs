import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyWebAssets } from "../tools/verify-web-assets.mjs";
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
  const local = gate.slice(gate.indexOf("if (isCommunity)"), gate.indexOf("const nativeGate"));
  assert.match(local, /return \([\s\S]*<WebGate authenticated=\{props.authenticated\}>/);
  assert.doesNotMatch(local, /PacAccountHost|PacFirstRun|MobileRegistration|PacGate/);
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
  const alerts = read("pac/settings/NotificationsPage.tsx");
  assert.match(alerts, /isCommunity \? gt.Mail is not set up\./);
  assert.match(alerts, /!isCommunity && <NotificationRow[\s\S]{0,300}Subscription ending/);
  const rail = read("pac/shell/PacIconRail.tsx");
  assert.match(rail, /!isCommunity && \(<div[\s\S]{0,1600}data-pac-computers-button/);
  assert.match(rail, /!isCommunity && <PacUpdatesRail/);
  assert.match(rail, /isCommunity \? <PacSettingsButton[\s\S]{0,300}: <PacAccountMenu/);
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
  const { buildDesktopIcons, buildDesktopTabs, isEmbeddedCapabilityApp } =
    await import("../clients/web/src/pac/desktop/desktop.logic.ts");
  const apps = ["art", "board", "calendar", "docs", "everything", "paper", "sheets", "slides", "vlc"].map((name) => {
    const manifest = JSON.parse(
      readFileSync(new URL("../aco/apps/" + name + "/pac-app.json", import.meta.url), "utf8"),
    );
    return { id: manifest.id, title: name, kind: "docker", manifest };
  });
  const remote = ["pac.computer", "pac.network", "pac.devices", "@pac/device-control"];
  const icons = remote.map((appId, order) => ({ appId, order }));
  const ids = buildDesktopIcons({ icons, apps }).map(({ id }) => id);
  for (const id of ["pac.files", "pac.terminal", "pac.browser", ...apps.map((app) => app.id).filter((id) => id !== "pac.everything")]) {
    assert.ok(ids.includes(id), id);
  }
  assert.ok(isEmbeddedCapabilityApp("pac.everything"));
  assert.ok(!ids.includes("pac.everything"));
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
  assert.match(preview, /if \(isCommunity && source.kind === "device"\) return null;[\s\S]*<DeviceMiniPlayer/);
  assert.match(read("components/chat/RightPanelSurfaceContent.tsx"), /if \(isCommunity\) return null;[\s\S]{0,240}<DevicePanel/);
  const tabs = read("components/RightPanelTabs.tsx");
  const buttons = tabs.match(/onClick: props\.onAddDevice/g);
  assert.equal(buttons.length, 2);
  assert.equal(tabs.match(/available: !isCommunity && props\.deviceAvailable/g).length, buttons.length);
  const vnc = read("pac/desktop/vncAccess.ts");
  assert.match(vnc, /function prepareVnc[^{]*[{]\s*if \(isCommunity\) return/);
  assert.match(vnc, /VITE_PAC_COMMUNITY === "1" \|\| isCommunity\s+\? Promise\.reject[\s\S]{0,140}import\("@novnc/);
  assert.match(read("pac/remote/remoteAssistancePeer.ts"), /if \(isCommunity\) throw[\s\S]*new RTCPeerConnection/);
});

test("the SSH build rejects web assets containing VNC, RTC and remote assistance transports", (t) => {
  const assets = mkdtempSync(join(tmpdir(), "pac-web-"));
  t.after(() => rmSync(assets, { recursive: true, force: true }));
  const file = join(assets, "renderer.js");
  writeFileSync(file, "const client = new WebSocket(url);");
  verifyWebAssets(assets);
  for (const symbol of [
    "RTCPeerConnection",
    "RTCSessionDescription",
    "RTCIceCandidate",
    "pac-assistance-input-v1",
    "noVNC",
    "@novnc/novnc",
  ]) {
    writeFileSync(file, symbol);
    assert.throws(() => verifyWebAssets(assets), /Unexpected remote transport/);
  }
  const build = readFileSync(new URL("../tools/build.mjs", import.meta.url), "utf8");
  assert.match(build, /VITE_PAC_COMMUNITY: "1"/);
  assert.match(build, /verifyWebAssets\("aco\/server\/dist\/client\/assets"\)/);
});
