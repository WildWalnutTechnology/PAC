import type { DesktopUpdateState } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { DESKTOP_DOWNLOAD_URL } from "~/branding";
import { getDesktopUpdateDownloadedVersion } from "~/components/desktopUpdate.logic";
import { ensureLocalApi } from "~/localApi";

import { meetsAppRequirement } from "../settings/systemVersion.logic";
import type { PacAppRequired } from "./updates.logic";

/** Both the settings card and the update dialog can check for a compatible desktop build. */
export function useAppUpdateCheck(
  desktop: DesktopUpdateState | null,
  required: PacAppRequired | null,
) {
  const gt = useGT();
  const minimum = required?.minimum ?? null;
  const active = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ minimum: string | null; message: string } | null>(null);
  const [checked, setChecked] = useState<{
    minimum: string | null;
    before: DesktopUpdateState | null;
    result: DesktopUpdateState;
  } | null>(null);

  // The IPC reply and the final state event can arrive in either order. A check can
  // also keep an old cached download when the feed has no compatible release.
  const attempt = checked?.minimum === minimum ? checked : null;
  const state = attempt && desktop === attempt.before ? attempt.result : desktop;
  const noOffer =
    required !== null &&
    attempt !== null &&
    (state?.status === "up-to-date" ||
      ((state?.status === "available" || state?.status === "downloaded") &&
        !meetsAppRequirement(getDesktopUpdateDownloadedVersion(state), minimum)));
  const manual = !desktop?.enabled || desktop.status === "disabled" || noOffer;
  const checking = state?.status === "checking" || (pending && !manual);
  const failure =
    error?.minimum === minimum
      ? error.message
      : state?.status === "error"
        ? state.message?.trim() || gt`Update check failed.`
        : null;

  const onClick = async () => {
    if (active.current || checking || desktop?.status === "downloading") return;
    active.current = true;
    setPending(true);
    setError(null);
    try {
      if (manual) {
        await ensureLocalApi().shell.openExternal(DESKTOP_DOWNLOAD_URL);
      } else {
        setChecked(null);
        const result = await window.desktopBridge?.checkForUpdate();
        if (!result?.checked || result.state.status === "error")
          setError({ minimum, message: result?.state.message?.trim() || gt`Update check failed.` });
        else setChecked({ minimum, before: desktop, result: result.state });
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message.trim() : "";
      setError({
        minimum,
        message: message || (manual ? gt`Unable to open link.` : gt`Update check failed.`),
      });
    } finally {
      active.current = false;
      setPending(false);
    }
  };
  return { manual, checking, pending, failure, noOffer, onClick };
}
