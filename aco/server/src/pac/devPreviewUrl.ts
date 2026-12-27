import { PreviewInvalidUrlError } from "@t3tools/contracts";
import { hasDevBrowserCredentials } from "@t3tools/pac-contracts";

/** Snapshot subscribers see loading URLs even when the browser later refuses navigation. */
export function devPreviewUrlError(url: string | undefined) {
  if (!url || !hasDevBrowserCredentials(url)) return;
  return new PreviewInvalidUrlError({
    inputLength: url.length,
    reason: "parse",
    cause: new Error("Local preview addresses cannot contain a user name or password."),
  });
}
