import { LLM_API, MEDIA_GENERATION, type MediaGenerationBalance } from "@t3tools/pac-contracts";
import { inferenceEndpoint, type Endpoint } from "../ingress/inferenceEndpoint.ts";
import { json, type PacHttpRoute, type PacModule, type PacTool } from "../module.ts";
import { isRecord, PacHttpError, readBoundedJson } from "../util.ts";
import { createMediaGeneration } from "./media.ts";
import { mediaCli } from "./mediaCli.ts";
import { createRouterInvoke, invalid, maxBytes } from "./router.ts";

const paidOperations = ["chat", "image", "video", "audio", "embeddings", "rerank"] as const;

// The standalone Mac package registers an authenticated, short-lived loopback gateway.
// Never direct a cloud computer's enrollment to a supplier balance endpoint.
function billingSource(target: Endpoint | undefined) {
  if (!target) return "none";
  return /^https:\/\/127\.0\.0\.1:\d{1,5}\/api\/runtime\/llm\/personal\/v1$/.test(target.base)
    ? "sunra"
    : "pac";
}

export function createLlmModule(
  endpoint = () => inferenceEndpoint("llm"),
  request = fetch,
  cli = mediaCli,
): PacModule {
  const invoke = createRouterInvoke(endpoint, request);

  async function personalBalance(): Promise<MediaGenerationBalance> {
    const target = endpoint();
    if (!target || billingSource(target) !== "sunra") return { state: "unavailable" };
    try {
      const response = await request(target.base + "/balance", {
        method: "GET",
        headers: { authorization: "Bearer " + target.token },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return { state: "unavailable" };
      }
      const result: unknown = await response.json();
      if (!isRecord(result)) return { state: "unavailable" };
      if (result.state === "permission") return { state: "permission" };
      const { availableUsd, frozenUsd } = result;
      if (
        result.state === "ready" &&
        typeof availableUsd === "number" &&
        Number.isFinite(availableUsd) &&
        typeof frozenUsd === "number" &&
        Number.isFinite(frozenUsd) &&
        frozenUsd >= 0
      )
        return { state: "ready", availableUsd, frozenUsd };
    } catch {
      // Keep balance errors and provider details out of the generation workflow.
    }
    return { state: "unavailable" };
  }

  let media: ReturnType<typeof createMediaGeneration>;
  return {
    name: "llm",
    async start(ctx) {
      media = createMediaGeneration(ctx, invoke, cli, () => billingSource(endpoint()), request);
    },
    async stop() {
      media?.close();
    },
    service: () => media?.images,
    routes: () => process.env.PAC_COMMUNITY === "1" ? media.routes : [
      ...media.routes,
      {
        method: "GET",
        auth: "session",
        path: MEDIA_GENERATION.balance,
        async handle() {
          return json(await personalBalance(), 200, { "cache-control": "no-store" });
        },
      },
      ...Object.values(LLM_API).map((path): PacHttpRoute => ({
        path,
        auth: "session",
        method: path === LLM_API.models ? "GET" : "POST",
        async handle(req) {
          if (
            path !== LLM_API.models &&
            !/^application\/json(?:;|$)/i.test(req.headers.get("content-type") ?? "")
          )
            throw new PacHttpError(415, "unsupported_media_type", "Expected JSON.");
          const result = await invoke(
            path,
            path === LLM_API.models ? undefined : await readBoundedJson(req, maxBytes),
          );
          return json(result, 200, { "cache-control": "no-store" });
        },
      })),
    ],
    tools: () => ([
      media.tool,
      {
        name: "pac_llm_models",
        description:
          "List available API models before calling pac_llm_invoke. This does not consume API credit.",
        keywords: ["模型", "API", "LLM"],
        readOnly: true,
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        handler: () => invoke(LLM_API.models),
      },
      {
        name: "pac_llm_invoke",
        description:
          "Spend shared account API credit on one model request. Prefer pac_media_generate for media unless a specific Router model or advanced input is required. Choose a model from pac_llm_models. For chat supply messages and optional max_tokens; for image supply prompt (or mode text-to-image / image-to-image / upscale with reference_image_urls, image_url, mask_url, markup_url); for video supply prompt and optional mode (text-to-video, image-to-video, first-last-frame, reference-to-video, video-to-video, video-extend, draft-to-video) plus media inputs uploaded via pac_llm_upload (first_frame_url, last_frame_url, video_url, audio_url, reference_image_urls, reference_video_urls, reference_audio_urls); for audio supply a music prompt and optional lyrics or is_instrumental; for embeddings supply input; for rerank supply query and documents. Use pac_llm_status for pending media jobs. Do not retry automatically.",
        keywords: [
          "模型",
          "文本生成",
          "生图",
          "图生图",
          "图像编辑",
          "生视频",
          "图生视频",
          "视频编辑",
          "音乐生成",
          "向量",
          "重排",
        ],
        readOnly: false,
        approval: "always",
        inputSchema: {
          type: "object",
          properties: {
            operation: { type: "string", enum: paidOperations },
            request: {
              type: "object",
              properties: { model: { type: "string" } },
              required: ["model"],
              additionalProperties: true,
            },
          },
          required: ["operation", "request"],
          additionalProperties: false,
        },
        handler: async (args) => {
          const operation = paidOperations.find((key) => key === args.operation);
          if (!operation || !isRecord(args.request) || typeof args.request.model !== "string")
            throw invalid();
          return invoke(LLM_API[operation], args.request);
        },
      },
      {
        name: "pac_llm_upload",
        description:
          "Initiate a pre-signed media upload (image, video, or audio) for PAC Router video/image inputs. PUT the local file bytes to the returned upload_url with the exact Content-Type, then pass file_url to pac_llm_invoke. Does not spend API credit.",
        keywords: ["媒体上传", "图生视频", "视频编辑", "生视频", "PAC Router"],
        readOnly: false,
        inputSchema: {
          type: "object",
          properties: {
            file_name: { type: "string" },
            content_type: { type: "string" },
          },
          required: ["file_name", "content_type"],
          additionalProperties: false,
        },
        handler: async ({ file_name, content_type }) => {
          if (
            typeof file_name !== "string" ||
            !file_name ||
            typeof content_type !== "string" ||
            !content_type
          )
            throw invalid();
          return invoke(LLM_API.upload, { file_name, content_type });
        },
      },
      {
        name: "pac_llm_status",
        description:
          "Check a job from pac_media_generate or pac_llm_invoke. While pending, wait and check the same id. Return completed data[].path or data[].url to the user. Do not automatically resubmit.",
        core: true,
        readOnly: true,
        inputSchema: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
          additionalProperties: false,
        },
        handler: async ({ id }, caller) => {
          if (typeof id !== "string" || !id) throw invalid();
          return media.status(id, caller);
        },
      },
    ] satisfies PacTool[]).filter((tool) => process.env.PAC_COMMUNITY !== "1" ||
      tool.name === "pac_media_generate" || tool.name === "pac_llm_status"),
  };
}

export const llmModule = createLlmModule();
