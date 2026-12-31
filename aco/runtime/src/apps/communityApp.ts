// oxlint-disable effecttsgo/node-builtin-import -- App Center downloads use the Docker driver outside Effect.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { isRecord, sha256 } from "../util.ts";
import type { Exec } from "./docker.ts";

export const CONTENT_DIGEST = /^[0-9a-f]{64}$/;
const SOURCE_LIMIT = 256 * 1024;
const RECIPE = `FROM node:22-alpine
ENV NODE_ENV=production PORT=8080 PAC_DATA_DIR=/data
WORKDIR /app
RUN mkdir -p /data && chown node:node /data
COPY server.mjs index.html ./
USER node
EXPOSE 8080
CMD ["node", "server.mjs", "--container"]
`;

export function verifiedSource(body: string, digest: string) {
  if (
    Buffer.byteLength(body) > SOURCE_LIMIT ||
    !CONTENT_DIGEST.test(digest) ||
    sha256(body) !== digest
  )
    return;
  let source: unknown;
  try {
    source = JSON.parse(body);
  } catch {
    return;
  }
  if (!isRecord(source)) return;
  const { html, server } = source;
  if (typeof html !== "string" || !html || typeof server !== "string" || !server) return;
  if (body !== JSON.stringify({ html, server })) return;
  return { html, server };
}

// The package contains text only. An author cannot supply build instructions or extra files.
export async function buildCommunityApp(
  image: string,
  catalogUrl: string | undefined,
  exec: Exec,
  get = fetch,
) {
  const digest = /^localhost\/pac-community-([0-9a-f]{64}):v1$/.exec(image)?.[1];
  if (!digest || !catalogUrl) throw new Error("Invalid App Center source reference.");
  const url = new URL(`community/${digest}.json`, catalogUrl);
  const response = await get(url, { signal: AbortSignal.timeout(30_000), redirect: "error" });
  if (!response.ok || !response.body) throw new Error("App Center source is unavailable.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > SOURCE_LIMIT) {
      await reader.cancel();
      throw new Error("App Center source exceeds size limit.");
    }
    chunks.push(value);
  }
  const source = verifiedSource(
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)),
    digest,
  );
  if (!source) throw new Error("App Center source failed verification.");
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pac-community-"));
  try {
    NodeFS.writeFileSync(NodePath.join(dir, "index.html"), source.html);
    NodeFS.writeFileSync(NodePath.join(dir, "server.mjs"), source.server);
    NodeFS.writeFileSync(NodePath.join(dir, "Dockerfile"), RECIPE);
    const result = await exec(["build", "--network=none", "-t", image, dir], {
      timeoutMs: 30 * 60_000,
    });
    if (result.code !== 0)
      throw new Error("App Center build failed. Check Docker and the Node 22 base image.");
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
}
