// oxlint-disable effecttsgo/global-date -- Space peers exchange bounded requests through the configured ACO ingress.
import * as NodeOS from "node:os";
import { SPACE, type SpaceDetail, type SpaceRelay } from "@t3tools/pac-contracts";
import type { PacHttpRoute, PacRequestContext } from "../module.ts";
import { PacHttpError, isRecord, readJson, sha256 } from "../util.ts";
import type { SpaceService } from "./service.ts";

const exchangePath = SPACE.list + "/member-exchange";
const maxExchangeBytes = 1024 * 1024;
const exchangeTooLarge = () =>
  new PacHttpError(413, "too_large", "Shared content exceeds the relay limit.");

async function readExchange(request: Request): Promise<unknown> {
  if (Number(request.headers.get("content-length")) > maxExchangeBytes) throw exchangeTooLarge();
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxExchangeBytes) {
        await reader.cancel();
        throw exchangeTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks, bytes).toString("utf8"));
  } catch {
    throw new PacHttpError(400, "invalid_json", "Request body is not valid JSON.");
  }
}

const safeId = /^[A-Za-z0-9_-]{1,160}$/;
const memberKey = (secret: string) => "space-guest:" + sha256(secret);
const projectRoute = SPACE.list + "/:id";
const sharedRoutes = new Set([
  "GET ",
  "GET /activity",
  "POST /issues",
  "PATCH /issues",
  "POST /knowledge",
]);

export function federateSpaces(
  routes: PacHttpRoute[],
  store: () => SpaceService,
  relay: () => SpaceRelay | undefined,
  send: typeof fetch = fetch,
): PacHttpRoute[] {
  const scoped = routes.filter(
    (r) => r.path === projectRoute || r.path.startsWith(projectRoute + "/"),
  );
  const routeKey = (r: PacHttpRoute) => r.method + " " + r.path.slice(projectRoute.length);
  const allowed = new Map(
    scoped.filter((r) => sharedRoutes.has(routeKey(r))).map((r) => [routeKey(r), r]),
  );
  const contact = async (server: string, body: unknown, signal: AbortSignal) => {
    const source = relay();
    if (!source) throw new PacHttpError(503, "unavailable", "This computer has no Space relay.");
    const payload = JSON.stringify({ payload: body, expires: Date.now() + 20000 });
    if (Buffer.byteLength(payload) > maxExchangeBytes) throw exchangeTooLarge();
    const response = await send(new URL("/hook/" + server + "/space/member", source.origin), {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: payload,
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    });
    if (response.status === 202)
      throw new PacHttpError(503, "offline", "The space computer is offline.");
    return response;
  };
  const publicRoute: PacHttpRoute = {
    method: "POST",
    path: exchangePath,
    auth: false,
    handle: async (request) => {
      const envelope = await readExchange(request);
      if (
        !isRecord(envelope) ||
        typeof envelope.expires !== "number" ||
        envelope.expires < Date.now() ||
        envelope.expires > Date.now() + 60000 ||
        !isRecord(envelope.payload)
      )
        throw new PacHttpError(410, "expired", "This request expired.");
      const b = envelope.payload;
      if (typeof b.secret !== "string" || !/^[\w-]{43}$/.test(b.secret))
        throw new PacHttpError(403, "forbidden", "Invalid member access.");
      const principal = memberKey(b.secret);
      if (b.op === "join") {
        if (
          typeof b.code !== "string" ||
          b.code.length > 64 ||
          typeof b.name !== "string" ||
          !b.name.trim() ||
          b.name.length > 100
        )
          throw new PacHttpError(400, "invalid_argument", "Invalid invitation.");
        const detail = store().join({ principal, name: b.name }, b.code);
        return Response.json({
          ...detail,
          sharedFrom: {
            server: relay()?.serverId ?? "",
            computer: NodeOS.hostname(),
            owner: detail.members.find((m) => m.role === "owner")?.name ?? "",
          },
        });
      }
      const route = typeof b.op === "string" && allowed.get(b.op);
      if (
        !route ||
        !isRecord(b.params) ||
        typeof b.params.id !== "string" ||
        !safeId.test(b.params.id)
      )
        throw new PacHttpError(403, "forbidden", "Unsupported space operation.");
      const params: Record<string, string> = { id: b.params.id };
      const url = new URL(
        "http://space.local" +
          route.path.replace(/:(\w+)/g, (_, key: string) => params[key]!) +
          (typeof b.query === "string" && b.query.startsWith("?") ? b.query : ""),
      );
      const method = route.method;
      const req = new Request(url, {
        method,
        ...(method === "GET" || method === "DELETE" ? {} : { body: JSON.stringify(b.body ?? {}) }),
      });
      return route.handle(req, { sessionId: principal, caller: { kind: "user" }, params, url });
    },
  };
  const local = routes.map((route): PacHttpRoute => {
    const handle = route.handle;
    if (route.path === SPACE.join)
      return {
        ...route,
        handle: async (request, ctx) => {
          const body = await readJson<unknown>(request.clone());
          if (!isRecord(body))
            throw new PacHttpError(400, "invalid_argument", "Invalid invitation.");
          const match =
            typeof body.code === "string" &&
            /^pac1\.([\w-]{1,128})\.([\w-]{1,64})$/.exec(body.code);
          if (!match) return handle(request, ctx);
          const [, server, code] = match;
          if (server === relay()?.serverId)
            return handle(
              new Request(request, { method: "POST", body: JSON.stringify({ ...body, code }) }),
              ctx,
            );
          if (!ctx.sessionId || body.projectId)
            throw new PacHttpError(
              400,
              "invalid_argument",
              "Join this shared project from the Space library.",
            );
          const secret = store().federationSecret(ctx.sessionId, server!);
          const response = await contact(
            server!,
            { op: "join", name: body.memberName, code, secret },
            request.signal,
          );
          if (!response.ok) return response;
          const detail = (await response.json()) as SpaceDetail;
          const id = store().rememberRemote(ctx.sessionId, server!, detail);
          return Response.json({ ...detail, id, projectId: null });
        },
      };
    if (!scoped.includes(route)) return route;
    return {
      ...route,
      handle: async (request, ctx: PacRequestContext) => {
        const id = ctx.params.id!;
        if (id.startsWith("remote.")) {
          const key = routeKey(route);
          if (!allowed.has(key) || !ctx.sessionId)
            throw new PacHttpError(
              403,
              "forbidden",
              "This operation is unavailable on a shared project.",
            );
          const remote = store().remoteMember(ctx.sessionId, id);
          const response = await contact(
            remote.server,
            {
              op: key,
              secret: remote.secret,
              params: { ...ctx.params, id: remote.spaceId },
              ...(ctx.url.search ? { query: ctx.url.search } : {}),
              ...(request.method === "GET" || request.method === "DELETE"
                ? {}
                : { body: await readJson(request) }),
            },
            request.signal,
          );
          if (key === "GET ") {
            if (response.status === 403 || response.status === 404)
              store().forgetRemote(ctx.sessionId, id);
            if (response.ok) {
              const detail = (await response.json()) as SpaceDetail;
              return Response.json({
                ...detail,
                id,
                projectId: null,
                ...(remote.sharedFrom ? { sharedFrom: remote.sharedFrom } : {}),
              });
            }
          }
          return response;
        }
        const response = await handle(request, ctx);
        if (route.path === projectRoute + "/invites" && response.ok && relay()) {
          const invite = (await response.json()) as { code: string; expiresAt: number };
          return Response.json(
            { ...invite, code: "pac1." + relay()!.serverId + "." + invite.code },
            { status: response.status },
          );
        }
        return response;
      },
    };
  });
  return [...local, publicRoute];
}
