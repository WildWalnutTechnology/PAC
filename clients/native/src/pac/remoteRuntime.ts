/**
 * A PAC cloud computer installs, runs and upgrades its own runtime (ARCHITECTURE 04 · 4.11).
 * The App runs the `t3` on its PATH whatever its version and adopts the running server; it
 * never downloads a release or starts a server. Only the orchestration protocol version
 * the server reports still has to match, which upstream checks before connecting.
 */
import { fetchRemoteEnvironmentDescriptor } from "@t3tools/client-runtime/environment";
import type { RemoteT3RunnerOptions } from "@t3tools/ssh/tunnel";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientRequest } from "effect/http";

// A port may be reused by another computer. Remember method support for the
// lifetime of the forward only, without retaining its URL or any response.
const getOnly = new WeakSet<object>();

export const pacSshCliRunner: RemoteT3RunnerOptions = {
  installedExecutable: "t3",
  adoptOnly: true,
  externalServerPort: 3773,
  verifyInitialForward: fetchRemoteEnvironmentDescriptor,
  // A silent forward gets one more read-only probe before any credentials are sent.
  silentTunnelRetryMs: 3_000,
  // Checking the forward doesn't need the whole App HTML. Descriptor and
  // session reads still go through the normal, authenticated connection flow.
  readinessClient: (client, tunnel) =>
    HttpClient.transform(client, (get, request) => {
      if (
        getOnly.has(tunnel) ||
        request.method !== "GET" ||
        !/^http:\/\/127\.0\.0\.1:\d+\/$/u.test(request.url)
      ) {
        return get;
      }
      return Effect.gen(function* () {
        const head = yield* client.execute(HttpClientRequest.setMethod(request, "HEAD"));
        // Older routers may only match GET. Don't retry a refusal or timeout.
        if (head.status !== 404 && head.status !== 405 && head.status !== 501) return head;
        const fallback = yield* get;
        if (fallback.status >= 200 && fallback.status < 300) getOnly.add(tunnel);
        return fallback;
      });
    }),
};
