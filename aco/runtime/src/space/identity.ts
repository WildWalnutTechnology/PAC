// oxlint-disable effecttsgo/node-builtin-import -- Plain PAC HTTP module outside the Effect runtime.
import * as NodeCrypto from "node:crypto";
import { readRuntimeConfig } from "../ingress/module.ts";
import type { IngressConfig } from "../ingress/client.ts";
import type { PacHttpRoute, PacRequestContext } from "../module.ts";
import { isRecord, PacHttpError } from "../util.ts";

export interface SpaceIdentityOptions {
  readonly config?: IngressConfig | null;
  readonly send?: typeof fetch;
}

const denied = () => new PacHttpError(403, "space_grant_invalid", "Space identity rejected.");
const unavailable = () => new PacHttpError(503, "unavailable", "Space identity unavailable.");

export function spaceIdentityRoutes(
  routes: PacHttpRoute[],
  options: SpaceIdentityOptions,
): PacHttpRoute[] {
  const config = options.config === undefined ? readRuntimeConfig() : options.config;
  const send = options.send ?? fetch;
  const key = NodeCrypto.randomBytes(32);
  const pending = new Map<string, Promise<string>>();

  // Only the adapter's authenticated session determines the challenge. No
  // session identifier, App token or runtime credential crosses to the other side.
  function challenge(ctx: PacRequestContext) {
    const { caller, sessionId } = ctx;
    if (!sessionId || caller.kind !== "user" || caller.botId || caller.threadId) throw denied();
    return NodeCrypto.createHmac("sha256", key).update(sessionId).digest("hex");
  }

  async function verify(binding: string, grant: string): Promise<string> {
    if (!config) throw unavailable();
    try {
      const url = new URL("/api/runtime/space-identity", config.controlPlaneUrl);
      if (url.protocol !== "https:" || url.username || url.password) throw unavailable();
      const response = await send(url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: { authorization: "Bearer " + config.token, "content-type": "application/json" },
        body: JSON.stringify({ serverId: config.serverId, challenge: binding, grant }),
      });
      if (response.status === 403) throw denied();
      if (!response.ok) throw unavailable();
      const body: unknown = await response.json();
      if (
        isRecord(body) &&
        typeof body.principal === "string" &&
        /^space-account-v1:[a-f0-9]{64}$/.test(body.principal)
      )
        return body.principal;
    } catch (error) {
      if (error instanceof PacHttpError) throw error;
    }
    throw unavailable();
  }

  const local = routes.map((route): PacHttpRoute => {
    // Federation authenticates its own member secrets and must never accept this header.
    if (route.auth === false) return route;
    return {
      ...route,
      auth: "session",
      async handle(request, ctx) {
        const grant = request.headers.get("x-pac-space-grant");
        // Legacy clients keep their original session-only ACL. Never link an
        // old membership to an account by claiming its name, role or project.
        if (grant === null) return route.handle(request, ctx);
        if (!/^[a-f0-9]{64}$/.test(grant)) throw denied();
        const binding = challenge(ctx);
        const id = binding + grant;
        let check = pending.get(id);
        if (!check) {
          check = verify(binding, grant).finally(() => pending.delete(id));
          pending.set(id, check);
        }
        const principal = await check;
        request.signal.throwIfAborted();
        // Space uses this field exclusively as its member key. Leave the
        // authenticated request and every other module's session untouched.
        return route.handle(request, { ...ctx, sessionId: principal });
      },
    };
  });
  return [
    {
      method: "GET",
      path: "/pac/space-identity",
      auth: "session",
      async handle(_request, ctx) {
        if (!config) throw unavailable();
        return Response.json(
          { serverId: config.serverId, challenge: challenge(ctx) },
          { headers: { "Cache-Control": "no-store" } },
        );
      },
    },
    ...local,
  ];
}
