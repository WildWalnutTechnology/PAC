import * as Effect from "effect/Effect";

import type * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

// Only the generated scaffold uses these defaults. Git author/committer environment
// variables still take precedence, and future commits inherit the user's config.
export const appProjectIdentityArgs = Effect.fn("PAC.appProjectIdentityArgs")(function* (
  git: GitVcsDriver.GitVcsDriver["Service"],
  cwd: string,
) {
  const [name, email] = yield* Effect.all(
    [git.readConfigValue(cwd, "user.name"), git.readConfigValue(cwd, "user.email")],
    { concurrency: 2 },
  );
  return [
    ...(name ? [] : ["-c", "user.name=PAC"]),
    ...(email ? [] : ["-c", "user.email=pac@localhost"]),
  ];
});
