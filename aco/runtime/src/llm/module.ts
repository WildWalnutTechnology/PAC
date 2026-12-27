import { MEDIA_GENERATION } from "@t3tools/pac-contracts";
import { json, type PacModule } from "../module.ts";
import { PacHttpError } from "../util.ts";
import { createMediaGeneration } from "./media.ts";
import { mediaCli } from "./mediaCli.ts";

export function createLlmModule(cli = mediaCli): PacModule {
  let media: ReturnType<typeof createMediaGeneration>;
  return {
    name: "llm",
    async start(ctx) {
      media = createMediaGeneration(ctx, cli);
    },
    async stop() {
      media?.close();
    },
    routes: () => [
      ...media.routes,
      {
        method: "GET",
        auth: "session",
        path: MEDIA_GENERATION.balance,
        handle: async () => json({ state: "unavailable" }, 200, { "cache-control": "no-store" }),
      },
    ],
    tools: () => [
      media.tool,
      {
        name: "pac_llm_status",
        description:
          "Check the image job returned by pac_media_generate. Wait for the same id if pending. Never resubmit on timeout.",
        core: true,
        readOnly: true,
        inputSchema: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
          additionalProperties: false,
        },
        handler: async ({ id }, caller) => {
          if (typeof id !== "string" || !id)
            throw new PacHttpError(400, "invalid_argument", "Specify an image job id.");
          return media.status(id, caller);
        },
      },
    ],
  };
}

export const llmModule = createLlmModule();
