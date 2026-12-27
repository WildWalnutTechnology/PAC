import {
  DEFAULT_BROWSER_PROFILE_ID,
  FILL_PREVIEW_VIEWPORT,
  type PreviewSessionSnapshot,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  previewNavStatus,
  readThreadPreviewState,
  type DesktopPreviewOverlay,
} from "~/previewStateStore";
import { pacDevRuntime } from "./chatLinks";
import { devPreviewError } from "./devPreviewPolicy";
import { isPacProduct } from "../product";

/** An unqualified user:password@host must not become a search query. */
export function validateDevAddressInput(raw: string) {
  if (!isPacProduct() || !raw.includes("@")) return;
  const error = devPreviewError(raw, undefined);
  if (error) throw error;
}

/** A thread's localhost must never fall through to a device webview. */
export function devPreviewOptions(
  url: string,
  snapshot: PreviewSessionSnapshot | null,
  serverBrowser: boolean,
) {
  if (!pacDevRuntime(url)) return undefined;
  const error = devPreviewError(url, serverBrowser);
  if (error) throw error;
  if (snapshot?.pacDevBrowser) return undefined;
  return {
    runtime: "server" as const,
    ...(snapshot
      ? {
          profileId: snapshot.profileId ?? DEFAULT_BROWSER_PROFILE_ID,
          viewport: snapshot.viewport ?? FILL_PREVIEW_VIEWPORT,
        }
      : {}),
  };
}

/** A shared server tab can change hands while opening. Only retire an unchanged local blank. */
export function canCloseBlankAfterDevOpen(
  threadRef: ScopedThreadRef,
  snapshot: PreviewSessionSnapshot,
  overlay: DesktopPreviewOverlay | null,
): boolean {
  if (
    snapshot.runtime === "server" ||
    snapshot.automationOwner ||
    previewNavStatus(snapshot, overlay)._tag !== "Idle" ||
    overlay?.loading ||
    (overlay && overlay.controller !== "none")
  )
    return false;
  const current = readThreadPreviewState(threadRef);
  return (
    current.sessions[snapshot.tabId] === snapshot &&
    (current.desktopByTabId[snapshot.tabId] ?? null) === overlay
  );
}
