/**
 * CLI 工具: GET /pac/cli-tools lists the computer's ordinary command-line tools with version,
 * update and sign-in state. Installation and updates are limited to the machine's own plans.
 */
import { CLI_TOOLS } from "@t3tools/pac-contracts";
import { CliToolsError, createCliToolsService, type CliToolsService } from "@t3tools/pac-cli-tools";

import { json, type PacHttpRoute, type PacModule } from "../module.ts";
import { PacHttpError } from "../util.ts";

const STATUS: Record<CliToolsError["code"], number> = {
  not_found: 404,
  not_updatable: 409,
  already_installed: 409,
  not_installable: 409,
  busy: 409,
};

/** The adapter may pass an empty stream for a bodyless POST. Never buffer a payload. */
async function hasBody(request: Request): Promise<boolean> {
  const reader = request.body?.getReader();
  if (!reader) return false;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return false;
    if (chunk.value.byteLength === 0) continue;
    await reader.cancel().catch(() => undefined);
    return true;
  }
}

export function createCliToolsModule(
  options: { service?: (home: string) => CliToolsService } = {},
): PacModule {
  return {
    name: "cli-tools",
    routes: (ctx) => {
      const service =
        options.service?.(ctx.homeDir) ?? createCliToolsService({ home: ctx.homeDir });
      return [
        {
          method: "GET",
          path: CLI_TOOLS.list,
          handle: async (_request, { url }) =>
            json(await service.report(url.searchParams.get("refresh") === "1")),
        },
        ...(["install", "update"] as const).map<PacHttpRoute>((operation) => ({
          method: "POST",
          path: CLI_TOOLS[operation](":id"),
          ...(operation === "install" ? { auth: "terminal" as const } : {}),
          handle: async (request, { params, url }) => {
            if (operation === "install" && (url.search || (await hasBody(request)))) {
              throw new PacHttpError(
                400,
                "invalid_argument",
                "CLI installation only accepts a tool ID.",
              );
            }
            const id = params.id ?? "";
            try {
              const result = await service[operation](id);
              ctx.log.info(`pac.cli-tools: ${operation}`, { id, ok: result.ok });
              return json(result);
            } catch (error) {
              if (error instanceof CliToolsError) {
                throw new PacHttpError(STATUS[error.code], error.code, error.message);
              }
              throw error;
            }
          },
        })),
      ];
    },
  };
}

export const cliToolsModule: PacModule = createCliToolsModule();
