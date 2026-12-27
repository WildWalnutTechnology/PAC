// oxlint-disable effecttsgo/node-builtin-import -- An independent user service survives a stopped T3 service.
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import { PORTABILITY, PORTABILITY_CHUNK_BYTES } from "@t3tools/pac-contracts";
import type { PacHttpRoute, PacModule } from "../module.ts";
import { json } from "../module.ts";
import { PacHttpError } from "../util.ts";

async function bodyBytes(request: Request, limit: number) {
  const reader = request.body?.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  if (reader) {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new PacHttpError(413, "too_large", "Part too large.");
      }
      parts.push(value);
    }
  }
  return Buffer.concat(parts);
}

export const portabilityModule: PacModule = {
  name: "portability",
  routes: (ctx) => {
    const socketPath = NodePath.join(ctx.homeDir, ".local/state/aco-portability/api.sock");
    const route = (method: PacHttpRoute["method"], path: string): PacHttpRoute => ({
      method,
      path,
      auth: "terminal",
      async handle(request, { url }) {
        const status = method === "GET" && path === PORTABILITY.status;
        if (
          ctx.t3BaseDir !== NodePath.join(ctx.homeDir, ".t3") ||
          ctx.dataDir !== NodePath.join(ctx.t3BaseDir, "pac") ||
          (ctx.t3StateDir && ctx.t3StateDir !== NodePath.join(ctx.t3BaseDir, "userdata"))
        ) {
          if (status) return json({ supported: false, job: null });
          throw new PacHttpError(409, "unsupported", "Unsupported ACO data location.");
        }
        const bytes = await bodyBytes(request, method === "PUT" ? PORTABILITY_CHUNK_BYTES : 8192);
        const offset = url.searchParams.get("offset") ?? "0";
        if (!/^\d{1,16}$/.test(offset))
          throw new PacHttpError(400, "invalid_argument", "Invalid offset.");
        return new Promise<Response>((resolve, reject) => {
          const req = NodeHttp.request(
            {
              socketPath,
              method,
              path: url.pathname + "?offset=" + offset,
              headers: { "content-length": bytes.length },
              signal: request.signal,
              timeout: 30_000,
            },
            (res) => {
              const chunks: Buffer[] = [];
              let size = 0;
              res.on("data", (chunk: Buffer) => {
                size += chunk.length;
                if (size > PORTABILITY_CHUNK_BYTES) res.destroy(new Error("Oversized response"));
                else chunks.push(chunk);
              });
              res.on("error", reject);
              res.on("end", () => {
                resolve(
                  new Response(new Uint8Array(Buffer.concat(chunks)), {
                    status: res.statusCode ?? 500,
                    headers: {
                      "content-type": res.headers["content-type"] ?? "application/json",
                      "cache-control": "no-store",
                    },
                  }),
                );
              });
            },
          );
          req.on("timeout", () => req.destroy(new Error("Timeout")));
          req.on("error", () => {
            if (status) resolve(json({ supported: false, job: null }));
            else
              reject(new PacHttpError(503, "unavailable", "The ACO transfer service is offline."));
          });
          req.end(bytes);
        });
      },
    });
    return [
      route("GET", PORTABILITY.status),
      route("POST", PORTABILITY.status),
      route("GET", PORTABILITY.unpack),
      route("PUT", PORTABILITY.status + "/:id/chunk"),
      route("GET", PORTABILITY.status + "/:id/download"),
    ];
  },
};
