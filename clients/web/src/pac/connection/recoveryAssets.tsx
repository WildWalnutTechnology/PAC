import { loadOptionalChunk, preloadChunk } from "~/lib/chunkReloadGuard";

const importArtwork = () => import("./RecoveryArtwork");

/** The recovery screen shows while the server is gone, so it has to work without its artwork. */
export const loadRecoveryArtwork = (load: typeof importArtwork = importArtwork) =>
  loadOptionalChunk(load).catch(() => ({ default: () => <></> }));

let started = false;

/** Fetches what the recovery screen draws with while the server can still send it. */
export function preloadRecoveryScreen() {
  if (started) return;
  started = true;
  preloadChunk(importArtwork);
  // The log's font. A failed download only leaves the fallback font.
  void document.fonts?.load('12px "Departure Mono"').catch(() => {});
}
