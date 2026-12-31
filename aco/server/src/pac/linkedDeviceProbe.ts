import * as Effect from "effect/Effect";
import { ExitCode } from "effect/process/ChildProcessSpawner";

import type * as ProcessRunner from "../processRunner.ts";
import { isLinkedDeviceGitCall, prepareLinkedDeviceGit } from "../vcs/linkedDeviceGit.ts";

const OPERATION = "RepositoryIdentityResolver.probe";

/**
 * Runs `git -C <folder> …` on the device when the folder is a device link: its repository is
 * there, so Git on this machine would find none. Every other command runs unchanged.
 */
export const withLinkedDeviceGit = (
  run: ProcessRunner.ProcessRunner["Service"]["run"],
): ProcessRunner.ProcessRunner["Service"]["run"] =>
  Effect.fnUntraced(function* (input) {
    const [flag, cwd, ...args] = input.args;
    if (
      input.command !== "git" ||
      flag !== "-C" ||
      cwd === undefined ||
      !isLinkedDeviceGitCall(OPERATION, cwd)
    ) {
      return yield* run(input);
    }
    // This machine's Git environment does not describe the device's.
    const linked = yield* Effect.promise(() =>
      prepareLinkedDeviceGit({ operation: OPERATION, cwd, args, env: {} }),
    );
    if (linked === null) return yield* run(input);
    if (linked._tag === "Failed") {
      return {
        stdout: "",
        stderr: linked.stderr,
        code: ExitCode(linked.exitCode),
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      };
    }
    const { env: _localEnv, ...rest } = input;
    const result = yield* run({
      ...rest,
      command: linked.command,
      args: linked.args,
      cwd: linked.spawnCwd,
    });
    return { ...result, stdout: linked.translateOutput(result.stdout) };
  });
