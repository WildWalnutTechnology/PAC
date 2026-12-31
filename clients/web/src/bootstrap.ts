import { showBootError } from "./lib/bootError";
import { chunkLoadState, handleChunkLoadErrors } from "./lib/chunkReloadGuard";
import { missingPacDesktopBridge } from "./pac/product"; // PAC: never start browser auth in a broken desktop window.

import { startBotReload } from "./pac/bots/botReload"; // PAC: overlap a live BOTS reload with startup.

const stopChunkLoadHandler = handleChunkLoadErrors();
startBotReload();

// Safari has no Symbol.dispose, so a lowered `using` finds no disposer there and throws.
for (const name of ["dispose", "asyncDispose"] as const) {
  if (!(name in Symbol)) {
    Object.defineProperty(Symbol, name, { value: Symbol.for(`Symbol.${name}`) });
  }
}

// Shared dev chunks need the React refresh preamble first. Catch failures before React mounts.
export const boot = (
  missingPacDesktopBridge()
    ? Promise.reject(new Error("PAC desktop bridge unavailable"))
    : import("./main")
)
  .then(({ startup }) => startup)
  .catch(async (error: unknown) => {
    // PAC: with the server gone the reload waits, so explain that instead of holding the splash.
    if (!chunkLoadState.reloadScheduled || (await chunkLoadState.stalled)) {
      // PAC: recovery artwork loads independently and must not schedule another reload.
      stopChunkLoadHandler();
      return showBootError(error);
    }
  });
