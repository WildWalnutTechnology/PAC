import * as Schema from "effect/Schema";
import { getMessages, msg } from "gt-react";

export class BrowserPreviewUnavailableError extends Schema.TaggedError<BrowserPreviewUnavailableError>()(
  "BrowserPreviewUnavailableError",
  { message: Schema.String },
) {}

export async function previewUnavailableError() {
  return new BrowserPreviewUnavailableError({
    message: (await getMessages())(msg("Preview access is unavailable for this client.")),
  });
}
