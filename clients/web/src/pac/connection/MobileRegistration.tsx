import { MOBILE_ACCESS, type PacMobileRegistration } from "@t3tools/pac-contracts";
import { randomUUID } from "~/lib/utils";
import { useEffect } from "react";
import { browserClientOs } from "~/connection/clientMetadata";
import { usePacSnapshot } from "../account/pacAccountStore";
import { usePacApi, usePacComputer } from "../usePacApi";

// Unlike a network registration, this also survives a switch to gateway-only access.
// Keep the random identifier scoped to this cloud computer.
function installationId(environmentId: string) {
  const key = "pac:mobile-installation:" + environmentId;
  try {
    const existing = localStorage.getItem(key);
    if (existing && /^[a-f0-9-]{36}$/u.test(existing)) return existing;
    const id = randomUUID();
    localStorage.setItem(key, id);
    return id;
  } catch {
    return null;
  }
}

/** Only describe our own authenticated client. The server owns connection state and grants. */
export function MobileRegistration() {
  const { computer } = usePacComputer();
  const api = usePacApi();
  const environmentId = computer?.status === "online" ? computer.environmentId : null;
  const deviceId = usePacSnapshot()?.deviceNode.deviceId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind the current authenticated mobile session to this installation on each prepared connection.
  useEffect(() => {
    if (!api || !environmentId) return;
    const platform = window.desktopBridge?.getClientPlatform?.();
    const os =
      platform === "android" ? "Android" : platform === "ios" ? "iOS" : browserClientOs(navigator);
    if (os !== "iOS" && os !== "Android") return;
    const id = installationId(environmentId);
    if (!id) return;
    const kind =
      window.__pacFormFactor ??
      (/ipad|macintosh|tablet/i.test(navigator.userAgent) ||
      (os === "Android" && !/mobile/i.test(navigator.userAgent))
        ? "tablet"
        : "phone");
    const controller = new AbortController();
    const data: PacMobileRegistration = {
      installationId: id,
      ...(deviceId ? { deviceId } : {}),
      os,
      kind,
      name: window.__pacMobileModel?.trim() ?? "",
    };
    // Older servers still see the ordinary OAuth session. Never delay opening the workspace.
    void api
      .post(MOBILE_ACCESS.register, data, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      })
      .catch(() => {});
    return () => controller.abort();
  }, [api, environmentId, deviceId]);
  return null;
}
