import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { PacGitHubTasksSchema, type PacGitHubTaskQuery } from "@t3tools/pac-bridge";
import * as Schema from "effect/Schema";

const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.Struct({ repository: Schema.Struct({ tasks: PacGitHubTasksSchema }) }),
      errors: Schema.optional(Schema.Array(Schema.Unknown)),
    }),
  ),
);

// Only fixed GitHub.com reads. Repository names and cursors are variables, never shell or GraphQL source.
export function githubTaskArgs({ repository, tab, state, cursor }: PacGitHubTaskQuery) {
  if (!/^[\w-]{1,100}\/[\w.-]{1,100}$/.test(repository) || (cursor && cursor.length > 4096))
    return null;
  const [owner, name] = repository.split("/");
  const field = tab === "prs" ? "pullRequests" : "issues";
  const filter =
    state === "all"
      ? ""
      : ",states:[" + { open: "OPEN", closed: "CLOSED", merged: "MERGED" }[state] + "]";
  const order = ",orderBy:{field:UPDATED_AT,direction:DESC}";
  const extra =
    tab === "prs" ? "author{login} merged isDraft headRefName baseRefName" : "author{login}";
  const query =
    "query($owner:String!,$name:String!,$cursor:String){repository(owner:$owner,name:$name){tasks:" +
    field +
    "(first:50,after:$cursor" +
    filter +
    order +
    "){nodes{__typename title url closed number updatedAt " +
    extra +
    "} pageInfo{hasNextPage endCursor}}}}";
  return [
    "api",
    "graphql",
    "--hostname",
    "github.com",
    "-f",
    "query=" + query,
    "-f",
    "owner=" + owner,
    "-f",
    "name=" + name,
    ...(cursor ? ["-f", "cursor=" + cursor] : []),
  ];
}

export const githubTasks = Effect.fn("pac.githubTasks")(function* (input: PacGitHubTaskQuery) {
  const args = githubTaskArgs(input);
  if (!args) return null;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const env = yield* HostProcess.Environment;
  const stdout = yield* spawner
    .string(
      ChildProcess.make("gh", args, {
        stdin: "ignore",
        stderr: "ignore",
        env:
          (yield* HostProcess.Platform) === "darwin"
            ? { ...env, PATH: "/opt/homebrew/bin:/usr/local/bin:" + env.PATH }
            : env,
      }),
    )
    .pipe(Effect.timeout("20 seconds"));
  const response = yield* decode(stdout);
  return response.errors?.length ? null : response.data.repository.tasks;
});
