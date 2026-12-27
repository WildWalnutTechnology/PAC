import { PAC_PREVIEW_PAINT_TAG } from "@t3tools/shared/htmlRender";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";
import { HttpServerResponse } from "effect/http";

const trailer = new TextEncoder().encode(PAC_PREVIEW_PAINT_TAG);

/** Serve old HTML attachments with the same first-paint signal as newly published pages. */
export const htmlPreviewResponse = Effect.fn("PAC.htmlPreviewResponse")(function* (
  path: string,
  headers: Record<string, string>,
  method: "GET" | "HEAD",
) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.stat(path);
  const body =
    method === "HEAD" ? Stream.empty : Stream.concat(fs.stream(path), Stream.succeed(trailer));
  return HttpServerResponse.stream(body, {
    headers,
    contentType: "text/html; charset=utf-8",
    contentLength: Number(info.size) + trailer.byteLength,
  });
});
