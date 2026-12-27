import type { ProviderInstallState, ProviderInstanceId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

// The same installer also runs background updates (no instance) and nested managed fallbacks.
// Forked fallback work inherits the initiating instance along with its cancellation handler.
export const InstallationOwner = Context.Reference<ProviderInstanceId | null>(
  "pac/harness/InstallationOwner",
  { defaultValue: () => null },
);

export const joinManagedInstallation = Effect.fn("InstallationOwner.join")(function* <E>(
  current: ProviderInstallState,
  failure: (operation: string, detail: string) => E,
) {
  if ((current.ownerInstanceId ?? null) !== (yield* InstallationOwner)) {
    return yield* Effect.fail(
      failure(
        "start",
        "Another installation is running on this computer. Try again when it finishes.",
      ),
    );
  }
  return current;
});

export const mayCancelInstallation = Effect.fn("InstallationOwner.mayCancel")(function* (
  current: ProviderInstallState,
  operationId: string,
) {
  return (
    current.operationId === operationId &&
    (current.ownerInstanceId ?? null) === (yield* InstallationOwner)
  );
});
