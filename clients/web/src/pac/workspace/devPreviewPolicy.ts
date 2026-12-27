import type { EnvironmentId, PreviewRuntime } from "@t3tools/contracts";
import { hasDevBrowserCredentials } from "@t3tools/pac-contracts";
import { msg } from "gt-react";

import { BrowserPreviewUnavailableError } from "~/browser/previewAvailability";
import { previewRuntimeFor, readServerBrowserCapability } from "~/browser/previewRuntime";
import { m } from "~/i18n/messages";
import { isPacProduct } from "../product";
import { pacDevRuntime } from "./chatLinks";

/** Validate before navigating an existing tab or remembering the address. */
export function devPreviewError(url: string | undefined, serverBrowser: boolean | undefined) {
  if (url && hasDevBrowserCredentials(url)) {
    return new BrowserPreviewUnavailableError({
      message: m(msg("Remove the user name and password from the local URL.")),
    });
  }
  if (serverBrowser === false) {
    return new BrowserPreviewUnavailableError({
      message: m(msg("This computer cannot run a browser.")),
    });
  }
  return undefined;
}

/** A saved desktop tab or pending capability check must never redirect a dev site to the device. */
export function resolvePreviewOpenRuntime(
  environmentId: EnvironmentId,
  url: string | undefined,
  requested: PreviewRuntime | undefined,
  restoreDev = false,
) {
  if (pacDevRuntime(url) || (restoreDev && isPacProduct())) {
    return devPreviewError(url, readServerBrowserCapability(environmentId)) ?? "server";
  }
  return requested ?? previewRuntimeFor(environmentId);
}
