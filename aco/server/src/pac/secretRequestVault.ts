/** A saved credential may answer a single-value card after the PAC runtime authorizes it. */
import {
  OrchestratorMcpFailure,
  SecretRef,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  pacFindSecretRequestInVault,
  type PacSecretRequestLookup,
} from "@t3tools/pac-aco-runtime/secrets/requestVault.ts";
import * as Effect from "effect/Effect";
import type * as SecretRequests from "../secrets/SecretRequests.ts";

export const pacSecretRequestFromVault = Effect.fn("pacSecretRequestFromVault")(function* (
  input: PacSecretRequestLookup & {
    readonly hasExistingCard: Effect.Effect<boolean, OrchestratorMcpFailure>;
    readonly secretRequests: SecretRequests.SecretRequests["Service"];
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
  },
) {
  const { secretRequests, hasExistingCard, ...lookup } = input;
  const found = yield* Effect.tryPromise({
    try: () => pacFindSecretRequestInVault(lookup),
    catch: () =>
      new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: "Could not authorize or look up a vault delivery.",
      }),
  }).pipe(Effect.catch((error) => Effect.logWarning(error.message).pipe(Effect.as(undefined))));
  if (!found) return undefined;
  if (found.kind === "conflict") {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "This clientRequestId already belongs to another secret request.",
    });
  }
  if (found.kind === "fresh" && (yield* hasExistingCard)) return undefined;
  const handle =
    found.kind === "saved"
      ? found.handle
      : yield* secretRequests
          .saveVaultValue({
            threadId: input.threadId,
            projectId: input.projectId,
            value: found.value,
            delivery: input.delivery,
          })
          .pipe(
            Effect.mapError(
              () =>
                // oxlint-disable-next-line t3code/require-error-cause -- Vault failures may contain secrets. The public MCP error must not carry the original exception.
                new OrchestratorMcpFailure({
                  code: "orchestration_error",
                  message:
                    "Could not deliver the saved credential. Retry with the same clientRequestId.",
                }),
            ),
            Effect.flatMap((fresh) =>
              Effect.try({
                try: () => found.complete(fresh),
                catch: () =>
                  new OrchestratorMcpFailure({
                    code: "orchestration_error",
                    message: "Could not commit the vault delivery.",
                  }),
              }),
            ),
          );
  if (!handle) return undefined;
  return input.delivery === "file"
    ? { status: "saved" as const, fromVault: found.name, file: handle }
    : { status: "saved" as const, fromVault: found.name, secretRef: SecretRef.make(handle) };
});
