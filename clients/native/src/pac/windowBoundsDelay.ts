import type * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

// A window drag can deliver hundreds of move events. Keep one sleeper and
// extend its deadline instead of interrupting and forking on every event.
export function windowBoundsDelay(clock: Clock.Clock, delayMs: number) {
  const now = () => Number(clock.monotonicTimeNanosUnsafe() / 1_000_000n);
  let deadline = 0;
  return {
    extend() {
      deadline = now() + delayMs;
    },
    wait: Effect.gen(function* () {
      let remaining = deadline - now();
      while (remaining > 0) {
        yield* Effect.sleep(remaining);
        remaining = deadline - now();
      }
    }),
  };
}
