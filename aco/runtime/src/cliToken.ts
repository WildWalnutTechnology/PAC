// oxlint-disable effecttsgo/node-builtin-import -- Constant-time token comparison, outside Effect.
/**
 * The token of this computer's command line (`pac`, `pacli`), written to ~/.config/pac/cli.json by
 * the nodes module. Kept free of workspace imports: mcp/McpHttpServer.ts reads it to let the local
 * command line use /mcp.
 */
import * as NodeCrypto from "node:crypto";

let token = "";

export const setLocalCliToken = (value: string): void => {
  token = value;
};

export const localCliTokenMatches = (presented: string): boolean => {
  if (!token || Buffer.byteLength(presented) !== token.length) return false;
  return NodeCrypto.timingSafeEqual(Buffer.from(presented), Buffer.from(token));
};

/** `Authorization: Bearer <token>` with the local command-line token. */
export const localCliAuthorized = (request: Request): boolean =>
  localCliTokenMatches((request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, ""));
