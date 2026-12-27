import type { GitCommandError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Request from "effect/Request";
import * as RequestResolver from "effect/RequestResolver";

import type { GitLocalStatusOptions, GitStatusDetails } from "../vcs/GitVcsDriver.ts";
import { isLinkedDeviceGitCall } from "../vcs/linkedDeviceGit.ts";

class LocalStatus extends Request.Class<
  { cwd: string } & Required<GitLocalStatusOptions>,
  GitStatusDetails,
  GitCommandError
> {}

// Group callers only until the read starts. A refresh after a write must never
// join an older status command, even while that command is still running.
export function batchGitStatus(
  read: (
    cwd: string,
    options?: GitLocalStatusOptions,
  ) => Effect.Effect<GitStatusDetails, GitCommandError>,
) {
  const resolver = RequestResolver.makeGrouped<LocalStatus, string>({
    key: ({ request }) =>
      [
        request.includeDivergence,
        request.includeBranchChanges,
        request.includeNumstat,
        request.fullStatCheck,
        request.cwd,
      ].join(":"),
    resolver: Effect.fn("PAC.readLocalGitStatus")(function* (entries) {
      const { cwd, includeDivergence, includeBranchChanges, includeNumstat, fullStatCheck } =
        entries[0].request;
      const result = yield* Effect.exit(
        read(cwd, { includeDivergence, includeBranchChanges, includeNumstat, fullStatCheck }),
      );
      for (const entry of entries) entry.completeUnsafe(result);
    }),
  });
  return (cwd: string, options?: GitLocalStatusOptions) => {
    if (isLinkedDeviceGitCall("GitVcsDriver.statusDetails.status", cwd)) return read(cwd, options);
    return Effect.request(
      new LocalStatus({
        cwd,
        includeDivergence: options?.includeDivergence !== false,
        includeBranchChanges: options?.includeBranchChanges === true,
        includeNumstat: options?.includeNumstat !== false,
        // A caller that acts on a clean tree must never share a relaxed read.
        fullStatCheck: options?.fullStatCheck === true,
      }),
      resolver,
    );
  };
}
