import type {
  ConnectionTarget,
  ConnectionTransientError,
} from "@t3tools/client-runtime/connection";
import * as Effect from "effect/Effect";
import { HttpClientError } from "effect/http";

import { PrimaryEnvironmentHttpClient } from "../../environments/primary/httpClient";
import { runPrimaryHttp } from "../../lib/runtime";
import { phoneRetryStep } from "./phoneRecovery";

/** The ladder step that waits 8-16 s. Without a cap the supervisor goes on to 300 s. */
const MAX_STEP = 3;
/** 2-4 s, for a dial that already spent most of the wait hanging. */
const AFTER_SLOW_DIAL_STEP = 1;
const SLOW_DIAL_MS = 8_000;

/** Whether this window's server is down, or up and accepting this session. A browser hides why a
 * socket was refused, so a rejected sign-in looks like a dead server until the server is asked.
 * Every unclear answer counts as a refusal, which keeps the supervisor's own waits. */
export const askServer = PrimaryEnvironmentHttpClient.pipe(
  Effect.flatMap((client) => client.auth.session({ headers: {} })),
  Effect.map((session) => session.authenticated),
  Effect.catch((error) =>
    Effect.succeed(
      HttpClientError.isHttpClientError(error) &&
        (error.response === undefined ||
          // A proxy in front of a stopped server.
          error.response.status === 502 ||
          error.response.status === 504),
    ),
  ),
  Effect.timeoutOrElse({ duration: "2 seconds", orElse: () => Effect.succeed(false) }),
);

const serverMayAcceptUs = Effect.tryPromise({
  try: () => runPrimaryHttp(askServer),
  catch: () => "unclear" as const,
}).pipe(Effect.orElseSucceed(() => false));

/** Stops the retry wait from growing past 16 s while someone can see the window.
 *
 * Only for the window's own server. SSH, T3 Connect and saved computers can renew account grants
 * or tokens while connecting, so they keep the supervisor's waits. So does a hidden window:
 * becoming visible already retries at once. */
export const makeRetryBackoffStep = (mayAcceptUs: Effect.Effect<boolean>) =>
  Effect.fn("VisibleRetry.step")(function* (
    target: ConnectionTarget,
    error: ConnectionTransientError,
    step: number,
    failedSetupMs = 0,
  ) {
    const phone = yield* phoneRetryStep(target, error, step, failedSetupMs);
    if (phone !== undefined) return phone;
    if (
      target._tag !== "PrimaryConnectionTarget" ||
      typeof document === "undefined" ||
      document.visibilityState !== "visible" ||
      error.httpStatus !== undefined ||
      error.failureCause !== undefined ||
      (error.reason !== "network" && error.reason !== "transport" && error.reason !== "timeout")
    )
      return undefined;
    // The same waits as the supervisor's, counted from the last session that opened.
    if (step <= MAX_STEP) return step;
    // A refusal is answered at once, so a dial that hung was not refused.
    if (error.reason !== "timeout" && !(yield* mayAcceptUs)) return undefined;
    return failedSetupMs >= SLOW_DIAL_MS ? AFTER_SLOW_DIAL_STEP : MAX_STEP;
  });

export const retryBackoffStep = makeRetryBackoffStep(serverMayAcceptUs);
