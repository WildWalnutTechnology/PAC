/**
 * This computer's own command line on /mcp: `pacli` and `pac mcp` sign in with the token the
 * runtime writes to ~/.config/pac/cli.json (0600, readable only by the computer's user). It gets
 * the PAC tools (desktop, apps, devices, files, connectors) and none of the server's thread tools. Tools
 * that need approval ask over MCP elicitation and are refused when the client cannot ask.
 */
import { localCliTokenMatches } from "@t3tools/pac-aco-runtime/cliToken.ts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";

export const LOCAL_CLI_NAMESPACE = "pac-local-cli";
export const LOCAL_CLI_LABEL = "PAC CLI";

export const isLocalCliScope = (scope: McpInvocationContext.McpInvocationScope): boolean =>
  scope.thread === undefined &&
  scope.client === undefined &&
  scope.requestNamespace === LOCAL_CLI_NAMESPACE;

/** Resolves the local command-line token to its /mcp scope; undefined for any other token. */
export const makeLocalCliResolver = Effect.gen(function* () {
  const environment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const environmentId = Option.isSome(environment)
    ? yield* environment.value.getEnvironmentId
    : undefined;
  return Effect.fn("Pac.localCliScope")(function* (token: string) {
    if (environmentId === undefined || !localCliTokenMatches(token)) return undefined;
    const scope: McpInvocationContext.McpInvocationScope = {
      environmentId,
      requestNamespace: LOCAL_CLI_NAMESPACE,
      thread: undefined,
      client: undefined,
      capabilities: new Set<McpInvocationContext.McpCapability>(["pac"]),
      issuedAt: yield* Clock.currentTimeMillis,
    };
    return scope;
  });
});
