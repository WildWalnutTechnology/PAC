import * as Effect from "effect/Effect";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import { Argument, Command } from "effect/cli";

import packageJson from "../../package.json" with { type: "json" };
import { authCommand } from "../cli/auth.ts";

// Load the ordinary CLI while the desktop verifies its SSH forward. No auth
// service, token or database write until the exact request arrives on stdin.
export const readPairingRequest = Effect.fn("pac.ssh.readPairingRequest")(function* <E, R>(
  input: Stream.Stream<Uint8Array, E, R>,
) {
  const expected = "pair\n";
  let matched = 0;
  yield* input.pipe(
    Stream.runForEachWhile((chunk) =>
      Effect.sync(() => {
        for (const byte of chunk) {
          if (byte !== expected.charCodeAt(matched)) {
            matched = -1;
            return false;
          }
          matched++;
        }
        return matched < expected.length;
      }),
    ),
  );
  return matched === expected.length;
}, Effect.timeout("30 seconds"));

export const pairOnRequest = Command.make("pair-on-request", {
  baseDir: Argument.String("base-dir"),
}).pipe(
  Command.withHandler(({ baseDir }) =>
    Effect.gen(function* () {
      const input = yield* Stdio.Stdio;
      if (!(yield* readPairingRequest(input.stdin))) {
        process.exitCode = 1;
        return;
      }
      return yield* Command.runWith(authCommand, { version: packageJson.version })([
        "pairing",
        "create",
        "--base-dir",
        baseDir,
        "--json",
      ]);
    }),
  ),
);
