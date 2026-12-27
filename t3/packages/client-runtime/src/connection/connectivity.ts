import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Stream from "effect/Stream";

import type {
  ConnectionTarget,
  ConnectionTransientError,
  NetworkStatus,
  PreparedConnection,
} from "./model.ts";
import type { ConnectionConnectOptions } from "./driver.ts"; // PAC: optional opening policy.

export class Connectivity extends Context.Service<
  Connectivity,
  {
    readonly status: Effect.Effect<NetworkStatus>;
    readonly changes: Stream.Stream<NetworkStatus>;
    // PAC: allow a proven responsive route to race a silent request.
    readonly allowRequestHandoff?: (prepared: PreparedConnection) => Effect.Effect<boolean>;
    // PAC: a streaming response can go silent after the original request was answered.
    readonly awaitReplyPause?: (prepared: PreparedConnection) => Effect.Effect<void> | undefined;
    readonly openSession?: ConnectionConnectOptions["openSession"]; // PAC: active workspace only.
    // PAC: let a foreground client pace transient retries without owning a second timer.
    readonly retryBackoffStep?: (
      target: ConnectionTarget,
      error: ConnectionTransientError,
      step: number,
      failedSetupMs: number,
    ) => Effect.Effect<number | undefined>;
    // PAC: a foreground interaction can wake this wait without resetting the retry ladder.
    readonly awaitRetryHint?: (
      target: ConnectionTarget,
      delayMs: number,
    ) => Effect.Effect<void> | undefined;
  }
>()("@t3tools/client-runtime/connection/connectivity") {}

const make = (service: Connectivity["Service"]) => Connectivity.of(service);

export const layer = (service: Connectivity["Service"]) =>
  Layer.succeed(Connectivity, make(service));
