import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

// The upstream feedback tool delivers reports through analytics. ACO has no default collector.
export const pacFeedbackAvailable = Config.String("T3CODE_TELEMETRY_HOST").pipe(
  Effect.map((host) => host.trim().length > 0),
  Effect.orElseSucceed(() => false),
);
