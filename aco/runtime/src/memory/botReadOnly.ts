import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

// During a rolling upgrade Bot memory stays readable while its writers wait.
export const botReadOnly = Config.Boolean("PAC_BOT_READ_ONLY").pipe(
  Config.withDefault(false),
  Effect.orDie,
);
