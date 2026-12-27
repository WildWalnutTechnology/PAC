import type { AppInteraction } from "@pac/analytics";
import {
  isAtomCommandInterrupted,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { beginSubmission } from "./analytics";

// Atom commands encode interruption in the result. Keep the result and error local.
export function measureCommand(environmentId: string | null, operation: AppInteraction) {
  const finish = beginSubmission(environmentId, operation);
  return (result: AtomCommandResult<unknown, unknown>) =>
    finish(
      result._tag === "Success"
        ? "success"
        : isAtomCommandInterrupted(result)
          ? "cancelled"
          : "failure",
    );
}
