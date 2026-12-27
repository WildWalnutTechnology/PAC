import {
  COMPUTER_LINK,
  PAC_SCREEN_MAX_VIEWPORT,
  isScreenTargetId,
  remoteActionUsesScreen,
  type PacComputerLinkState,
  type PacRemoteWindowAction,
  type PacScreenCodec,
  type PacScreenOpening,
} from "@t3tools/pac-contracts";
import { useEffect, useState } from "react";

import type { PacApi } from "../api";
import { usePacCachedRead } from "../cache/pacCache";
import { mobileScreen } from "../connection/mobileScreen";
import { remoteScreenBlocker, remoteScreenBridge } from "../connection/remoteScreenAccess";
import { readRemoteScreenPrefs } from "../connection/remoteScreenPrefs";
import { isMissingScreenRoute, type ScreenOpening } from "../connection/remoteScreenSession";
import { prepareScreenController } from "../connection/screenController";
import { usePaperTouch } from "../shell/pacPhone";
import {
  findLocalLinkedDevice,
  pacLinkPath,
  type LocalDeviceIdentity,
} from "../workspace/computerLink.logic";
import { readPacComputerLinkState } from "../workspace/useComputerLink";

const taken = new WeakSet<PacScreenOpening>();
const pixels = (edge: number) =>
  Math.min(PAC_SCREEN_MAX_VIEWPORT, Math.ceil((edge * window.devicePixelRatio) / 64) * 64);

/** A touch renderer without a native direct path always needs the relay. The saved list
 * only advertises a capability. Permissions and the ticket both come from this opening. */
export function useScreenAccess(input: {
  api: PacApi | null;
  slug: string;
  environmentId: string | null;
  target: string | undefined;
  screenOpen: string | undefined;
  action: PacRemoteWindowAction;
  embedded: boolean;
  local: LocalDeviceIdentity | null;
  codec: PacScreenCodec | "checking" | undefined;
}) {
  const { api, slug, environmentId, target, screenOpen, action, embedded, codec } = input;
  const touch = usePaperTouch();
  // A rotation or device-list refresh must never replace a live connection.
  const [initial] = useState(() => {
    if (
      !touch ||
      remoteScreenBridge() ||
      mobileScreen() ||
      !api ||
      !environmentId ||
      embedded ||
      screenOpen !== undefined ||
      !isScreenTargetId(target) ||
      (action !== "view" && action !== "control")
    )
      return null;
    const list = readPacComputerLinkState(environmentId);
    if (!list?.canOpenScreen || !list.available) return null;
    const matches = list.devices.filter((entry) => entry.slug === slug);
    if (
      matches.length !== 1 ||
      matches[0]?.id !== target ||
      findLocalLinkedDevice(matches, input.local)
    )
      return null;
    const { quality } = readRemoteScreenPrefs(target);
    const width = pixels(window.innerWidth);
    const height = pixels(window.innerHeight);
    return {
      api,
      environmentId,
      slug,
      target,
      mode: action,
      path: pacLinkPath(COMPUTER_LINK.screenOpen, { slug }),
      options: {
        mode: action,
        deviceId: target,
        ...(quality !== "auto" ? { quality: quality === "original" ? "high" : quality } : {}),
        ...(width > 0 && height > 0 ? { viewport: { width, height } } : {}),
      },
    };
  });
  const selection =
    initial &&
    initial.api === api &&
    initial.environmentId === environmentId &&
    initial.slug === slug &&
    initial.target === target &&
    initial.mode === action &&
    !embedded &&
    screenOpen === undefined
      ? initial
      : null;
  const [key, setKey] = useState<{
    for: NonNullable<typeof selection>;
    controller: Awaited<ReturnType<typeof prepareScreenController>>;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load the nonextractable controller key alongside the codec probe
  useEffect(() => {
    if (!selection) return;
    let current = true;
    void prepareScreenController(selection.api, selection.mode, selection.target).then(
      (controller) => {
        if (current) setKey({ for: selection, controller });
      },
    );
    return () => {
      current = false;
    };
  }, [selection]);
  const controller = key?.for === selection ? key.controller : null;
  const check = usePacCachedRead<PacScreenOpening>({
    api,
    scope: null,
    persist: false,
    method: "POST",
    path: selection?.path ?? null,
    body:
      selection && controller && codec !== "checking"
        ? { ...selection.options, ...controller.fields, ...(codec ? { codec } : {}) }
        : null,
    reportRefreshErrors: true,
    timeoutMs: 15_000,
  });
  const combined = selection !== null && !isMissingScreenRoute(check.error, selection.path);
  const screen = remoteActionUsesScreen(action);
  const ordinary = usePacCachedRead<PacComputerLinkState>({
    api,
    scope: null,
    path: combined ? null : COMPUTER_LINK.state,
    query: screen ? { screen: slug, screenOpen } : {},
    timeoutMs: screen ? 15_000 : undefined,
  });
  const getOpening = (): ScreenOpening | undefined => {
    const reply = check.data;
    if (!reply) return;
    const { device, ticket } = reply;
    if (
      !selection ||
      !controller ||
      device?.id !== selection.target ||
      device.slug !== selection.slug ||
      typeof ticket !== "string" ||
      !ticket ||
      !device.screen ||
      remoteScreenBlocker(device, null, selection.mode)
    )
      return;
    return {
      take(request, signal) {
        if (
          taken.has(reply) ||
          signal.aborted ||
          request.api !== selection.api ||
          request.mode !== selection.mode ||
          request.slug !== selection.slug ||
          request.target !== selection.target
        )
          return null;
        taken.add(reply);
        return { ticket, proveHost: controller.proof(signal) };
      },
    };
  };
  const opening = getOpening();
  if (!combined) return { ...ordinary, opening: undefined };
  const device = check.data?.device;
  // No authenticated ticket for an otherwise available device is a failed check,
  // not permission to issue another ticket via the legacy route.
  const unverified = device && !opening && !remoteScreenBlocker(device, null, action);
  return {
    ...check,
    loading: !controller || codec === "checking" || check.loading,
    data: {
      available: true,
      canPinDeviceFiles: check.data?.canPinDeviceFiles === true,
      devices: device ? [unverified ? { ...device, screen: null } : device] : [],
    },
    opening,
  };
}
