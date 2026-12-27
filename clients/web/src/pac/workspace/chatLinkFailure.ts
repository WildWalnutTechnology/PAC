import { msg } from "gt-react";
import { isBrowserOpenError } from "~/browser/openFileInPreview";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";

/** Only client-generated messages are safe to show. Transport failures can include the URL. */
export function notifyChatLinkFailure(error: unknown) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: m(msg("Unable to open link in browser")),
      description: isBrowserOpenError(error) ? error.message : undefined,
    }),
  );
}
