import { isCommunityAppId } from "@t3tools/pac-contracts";

import { readIngressConfig } from "../ingress/module.ts";
import type { PacTool } from "../module.ts";
import { isRecord, PacHttpError, requireString } from "../util.ts";
import type { AppDomainOptions } from "./appDomains.ts";
import { CONTENT_DIGEST, verifiedSource } from "./communityApp.ts";
import type { AppsService } from "./manager.ts";
import { appSlug, containerName } from "./manifest.ts";

const actions = {
  publish: [
    "submit",
    "Submit a reviewed custom app to public App Center. Sends the title, description, network requirement and the exact index.html and server.mjs sources for review and public distribution. Requires explicit approval. Pending is not published.",
  ],
  publication_status: ["status", "Check this computer's App Center submission or public listing."],
  unpublish: [
    "withdraw",
    "Withdraw an App Center submission or remove a public listing. Keeps installed copies. Requires explicit approval.",
  ],
} as const;
const CUSTOM_ID = /^custom\.[a-z0-9][a-z0-9._-]{0,55}$/;
const READ_FILES = `const fs = require("node:fs");
const read = name => {
  const stat = fs.lstatSync(name);
  if (!stat.isFile() || stat.size > 262144) process.exit(1);
  return fs.readFileSync(name, "utf8");
};
process.stdout.write(JSON.stringify({ html: read("/app/index.html"), server: read("/app/server.mjs") }));`;

async function submission(apps: AppsService, appId: string, args: Record<string, unknown>) {
  const app = apps.get(appId);
  const runtime = app?.manifest?.runtime;
  if (
    !app ||
    app.kind !== "docker" ||
    app.source !== "custom" ||
    app.state !== "running" ||
    runtime?.port !== 8080 ||
    !runtime.image ||
    runtime.compose ||
    Object.keys(runtime.env ?? {}).length
  ) {
    throw new PacHttpError(
      409,
      "not_publishable",
      "Start the installed PAC template app. Only standalone port 8080 apps without custom environment variables are supported.",
    );
  }
  const description = requireString(args, "description").trim();
  const sha = requireString(args, "sha256");
  if (
    !CONTENT_DIGEST.test(sha) ||
    !description ||
    description.length > 400 ||
    app.title.length > 80 ||
    /[\r\n]/.test(app.title + description)
  )
    throw new PacHttpError(
      400,
      "invalid_argument",
      "Check the reviewed source hash, title and single-line description.",
    );
  const result = await apps.docker.exec(
    ["exec", containerName(appSlug(appId)), "node", "-e", READ_FILES],
    { timeoutMs: 10_000 },
  );
  const source = result.code === 0 && verifiedSource(result.stdout, sha);
  if (!source)
    throw new PacHttpError(
      409,
      "source_mismatch",
      "Installed source differs from the reviewed package or exceeds 256 KiB. Review the app again before publishing.",
    );
  return {
    title: app.title,
    description,
    network: app.manifest?.needs?.network ?? "egress",
    ...source,
  };
}

function unavailable() {
  return new PacHttpError(
    502,
    "publication_unavailable",
    "App Center could not confirm the result. Check publication status before retrying.",
  );
}

export function appPublicationTools(
  current: () => AppsService,
  options: Pick<AppDomainOptions, "config" | "fetch"> = {},
): PacTool[] {
  return Object.entries(actions).map(([name, [action, description]]): PacTool => ({
    name: "pac_app_" + name,
    description,
    keywords: ["应用中心", "上架", "公开发布", "下架"],
    readOnly: action === "status",
    approval: action === "status" ? "never" : "always",
    inputSchema: {
      type: "object",
      properties: {
        appId: {
          type: "string",
          pattern: CUSTOM_ID.source,
          description: "Original custom app ID on this computer.",
        },
        ...(action === "submit"
          ? {
              sha256: {
                type: "string",
                pattern: CONTENT_DIGEST.source,
                description:
                  "Hash of reviewed code from the pac-create-app publication.mjs script.",
              },
              description: {
                type: "string",
                minLength: 1,
                maxLength: 400,
                description: "Single-line public listing description.",
              },
            }
          : {}),
      },
      required: action === "submit" ? ["appId", "sha256", "description"] : ["appId"],
      additionalProperties: false,
    },
    handler: async (args) => {
      const appId = requireString(args, "appId");
      if (!CUSTOM_ID.test(appId))
        throw new PacHttpError(400, "invalid_argument", "Expected a custom app ID.");
      const config = options.config === undefined ? readIngressConfig() : options.config;
      if (!config)
        throw new PacHttpError(
          503,
          "not_configured",
          "App Center publishing requires a connected PAC cloud computer.",
        );
      const fields = action === "submit" ? await submission(current(), appId, args) : {};
      try {
        const url = new URL("/api/runtime/app-publication", config.controlPlaneUrl);
        if (
          url.protocol !== "https:" &&
          !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
        )
          throw unavailable();
        const result = await (options.fetch ?? fetch)(url, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
          headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ serverId: config.serverId, action, appId, ...fields }),
        });
        if (result.status === 409)
          throw new PacHttpError(
            409,
            "publication_conflict",
            "Check the existing App Center submission before submitting a new version.",
          );
        if (!result.ok) throw unavailable();
        const value: unknown = await result.json();
        if (!isRecord(value) || value.appId !== appId) throw unavailable();
        const { state, catalogId, sha256 } = value;
        if (
          state !== "pending" &&
          state !== "published" &&
          state !== "unpublished" &&
          state !== "rejected"
        )
          throw unavailable();
        if (catalogId !== null && (typeof catalogId !== "string" || !isCommunityAppId(catalogId)))
          throw unavailable();
        if (sha256 !== null && (typeof sha256 !== "string" || !CONTENT_DIGEST.test(sha256)))
          throw unavailable();
        if (
          (state === "published" && !catalogId) ||
          (action === "submit" && sha256 !== args.sha256)
        )
          throw unavailable();
        return { appId, state, catalogId, sha256 };
      } catch (error) {
        if (error instanceof PacHttpError) throw error;
        throw unavailable();
      }
    },
  }));
}
