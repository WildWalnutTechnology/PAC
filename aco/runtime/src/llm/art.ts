import {
  LLM_API,
  type ArtMedia,
  type MediaGenerationInfo,
  type MediaTool,
} from "@t3tools/pac-contracts";
import { dispatchPaused } from "../maintenance/dispatch.ts";
import type { PacCaller, PacRuntimeContext } from "../module.ts";
import { isRecord, PacHttpError } from "../util.ts";
import { httpsUrl, routerLastFrame, type createAppImages } from "./images.ts";
import { artInputs, type ArtUpload } from "./artInputs.ts";
import { artImage, artVideo } from "./artModels.ts";
import { imageParams, videoParams, requiresRouter, validateArt } from "./artRequest.ts";
import type { Invoke } from "./media.ts";

const caller: PacCaller = { kind: "user", sourceApp: "pac.art" };
const invalid = (message: string) => new PacHttpError(400, "invalid_argument", message);
const disabled = () =>
  new PacHttpError(403, "media_disabled", "请先在 ACO 的媒体生成设置中启用此工具。");
const unavailable = () =>
  new PacHttpError(503, "media_unavailable", "当前模型不可用，请检查 ACO 的媒体生成设置。");
const ratios = ["1:1", "16:9", "9:16", "4:3", "3:4"];
function draftHandle(reply: unknown) {
  return isRecord(reply) &&
    reply.status === "completed" &&
    reply.tool === "router" &&
    reply.model === "seedance-2.5" &&
    typeof reply.draft_task_id === "string" &&
    /^[a-zA-Z0-9_-]{1,160}$/.test(reply.draft_task_id)
    ? reply.draft_task_id
    : undefined;
}
const videoLimit = 96 * 1024 * 1024;
type Preferences = MediaGenerationInfo["preferences"] & { revision: string };
type Job = { id: string };

export interface ArtMediaService {
  catalog(): Promise<ArtMedia>;
  stage?(request: Request, intent: ArtUpload): Promise<Job>;
  start(input: unknown): Promise<Job>;
  status(id: string): Promise<{
    id: string;
    status: string;
    error?: string;
    renderer?: MediaTool;
    model?: string;
    canFinalize?: boolean;
    hasLastFrame?: boolean;
  }>;
  file(id: string, kind: "image" | "video" | "last-frame"): Promise<Response>;
}

export function createAppArt(options: {
  ctx: PacRuntimeContext;
  invoke: Invoke;
  request: typeof fetch;
  preferences(): Preferences;
  installed(): Promise<MediaGenerationInfo["installed"]>;
  images: ReturnType<typeof createAppImages>;
  direct(
    caller: PacCaller,
    kind: "image" | "video",
    model: string,
    params: Record<string, unknown>,
  ): Promise<Job>;
  orderedImage(
    caller: PacCaller,
    prompt: string,
    tools: MediaTool[],
    model: string,
    ratio?: string,
  ): Job;
  status(id: string, caller: PacCaller): Promise<unknown>;
}): ArtMediaService {
  const { images, preferences } = options;
  const inputs = artInputs(options.invoke, options.request);
  async function stage(request: Request, intent: ArtUpload) {
    current(intent.revision);
    const caps = await catalog();
    const image = caps.image.models?.find((m) => m.id === intent.model);
    const video = caps.videoModels?.find((m) => m.model === intent.model);
    return inputs.upload(request, intent, (type) => {
      current(intent.revision);
      if (intent.kind === "image") return type === "image" && !!image?.maxReferences;
      if (!video) return false;
      if (type === "video") return !!video.maxReferenceVideos;
      if (type === "audio") return !!video.maxReferenceAudios;
      return !!video.maxReferenceImages || video.modes.includes("image-to-video");
    });
  }

  async function catalog(): Promise<ArtMedia> {
    const [result, installed] = await Promise.all([
      options.invoke(LLM_API.models).catch(() => null),
      options.installed(),
    ]);
    const prefs = preferences();
    const rows = isRecord(result) && Array.isArray(result.data) ? result.data.filter(isRecord) : [];
    const imageModels = prefs.image.includes("router")
      ? rows.map(artImage).filter((row) => row !== undefined)
      : [];
    const videoModels = prefs.videoModel
      ? rows.map(artVideo).filter((row) => row !== undefined)
      : [];
    const router = imageModels.find((row) => row.id === prefs.imageModel);
    const video = videoModels.find((row) => row.model === prefs.videoModel);
    return {
      revision: prefs.revision,
      image: {
        order: prefs.image,
        installed,
        model: prefs.imageModel,
        models: imageModels,
        ...(router && { router }),
      },
      video: video ?? null,
      videoModels,
    };
  }

  function current(revision: string) {
    const prefs = preferences();
    if (revision !== prefs.revision)
      throw new PacHttpError(409, "settings_changed", "媒体设置已更改，请刷新后再确认生成。");
    if (dispatchPaused(options.ctx.dataDir)) throw new PacHttpError(429, "busy", "ACO 正在维护。");
    return prefs;
  }

  async function start(input: unknown) {
    const draft = validateArt(input);
    const { kind, prompt, revision, tool, ratio, references = [] } = draft;
    const prefs = current(revision);
    if (kind === "image") {
      if (!prefs.image.length || (tool && !prefs.image.includes(tool))) throw disabled();
      if (
        !requiresRouter(draft) &&
        tool !== "router" &&
        !(prefs.image.length === 1 && prefs.image[0] === "router")
      ) {
        if (ratio !== undefined && !ratios.includes(ratio)) throw invalid("不支持此图片比例。");
        const { id } = options.orderedImage(
          caller,
          prompt,
          tool ? [tool] : prefs.image,
          prefs.imageModel,
          ratio,
        );
        return { id };
      }
      if ((tool && tool !== "router") || !prefs.image.includes("router")) throw disabled();
    } else if (!prefs.videoModel) throw disabled();

    const caps = await catalog();
    current(revision);
    const model = draft.model ?? (kind === "image" ? prefs.imageModel : prefs.videoModel);
    if (!model) throw disabled();
    const inputsForJob = references.map((ref) =>
      ref.startsWith("pac-input-")
        ? inputs.take(ref, { kind, model, revision })
        : { type: "image" as const, ...images.inline(ref) },
    );
    const videos = inputsForJob.filter((f) => f.type === "video").length;
    const audios = inputsForJob.filter((f) => f.type === "audio").length;
    let params: Record<string, unknown>;
    if (kind === "image") {
      const image = caps.image.models?.find((row) => row.id === model);
      if (!image)
        throw draft.model ? invalid("所选图片模型不在当前 PAC Router 目录中。") : unavailable();
      params = imageParams(draft, image);
    } else {
      const video = caps.videoModels?.find((row) => row.model === model);
      if (!video)
        throw draft.model ? invalid("所选视频模型不在当前 PAC Router 目录中。") : unavailable();
      params = videoParams(draft, video, videos, audios);
      if (draft.draftJob) {
        // The media service resolves only a still-live receipt owned by this app.
        // A supplier ticket is never accepted from or returned to the browser.
        const handle = draftHandle(await options.status(draft.draftJob, caller));
        if (!handle) throw invalid("草稿已失效，或没有可用的高清版本。");
        params.draft_task_id = handle;
      }
    }
    if (references.length) {
      const mask = draft.mask ? images.inline(draft.mask) : undefined;
      const markup = draft.markup ? images.inline(draft.markup) : undefined;
      const urls: { image: string[]; video: string[]; audio: string[] } = {
        image: [],
        video: [],
        audio: [],
      };
      for (let index = 0; index < inputsForJob.length; index += 3) {
        current(revision);
        const batch = inputsForJob.slice(index, index + 3);
        const ready = await Promise.all(
          batch.map(async (file) => ({
            type: file.type,
            url: "url" in file ? file.url : await images.upload(file.bytes, file.mimeType),
          })),
        );
        for (const item of ready) urls[item.type].push(item.url);
      }
      if (
        kind === "image" ||
        ["reference-to-video", "video-to-video", "video-extend"].includes(String(params.mode))
      ) {
        if (urls.image.length) params.reference_image_urls = urls.image;
        if (mask) params.mask_url = await images.upload(mask.bytes, mask.mimeType);
        if (markup) params.markup_url = await images.upload(markup.bytes, markup.mimeType);
      } else if (urls.image.length) {
        params.first_frame_url = urls.image[0];
        if (urls.image[1]) params.last_frame_url = urls.image[1];
      }
      if (urls.video.length) params.reference_video_urls = urls.video;
      if (urls.audio.length) params.reference_audio_urls = urls.audio;
    }
    current(revision);
    const { id } = await options.direct(caller, kind, model, params);
    return { id };
  }

  async function file(id: string, kind: "image" | "video" | "last-frame") {
    if (kind !== "video") {
      const { bytes, mimeType } = await images.file(id, caller, kind === "last-frame");
      return new Response(new Uint8Array(bytes), { headers: { "content-type": mimeType } });
    }
    const reply = await options.status(id, caller);
    const first: unknown =
      isRecord(reply) && reply.status === "completed" && Array.isArray(reply.data)
        ? reply.data[0]
        : undefined;
    const url = isRecord(first) ? httpsUrl(first.url) : undefined;
    if (!url) throw new PacHttpError(409, "not_ready", "视频暂时不可用。");
    const response = await options
      .request(url, { redirect: "error", signal: AbortSignal.timeout(120_000) })
      .catch(() => null);
    if (
      !response?.ok ||
      !response.body ||
      Number(response.headers.get("content-length")) > videoLimit
    ) {
      await response?.body?.cancel();
      throw new PacHttpError(503, "download_failed", "无法获取视频或视频超过 96 MB。");
    }
    // Never relay the signed URL, cookies, or arbitrary supplier headers to the app.
    let size = 0;
    const bounded = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          size += chunk.length;
          if (size > videoLimit) throw new Error("Video too large");
          controller.enqueue(chunk);
        },
      }),
    );
    const type = response.headers.get("content-type")?.split(";")[0];
    return new Response(bounded, {
      headers: {
        "content-type": type === "video/webm" || type === "video/quicktime" ? type : "video/mp4",
      },
    });
  }

  return {
    catalog,
    stage,
    start,
    file,
    async status(id) {
      const reply = await options.status(id, caller);
      if (isRecord(reply) && reply.status === "pending") return { id, status: "pending" };
      if (isRecord(reply) && reply.status === "completed") {
        const { tool, model } = reply;
        // Only the effective renderer and model may leave ACO. Never expose a CLI
        // path, upstream job handle, signed URL or other supplier metadata.
        return {
          id,
          status: "completed",
          ...(draftHandle(reply) && { canFinalize: true }),
          ...(routerLastFrame(reply) && { hasLastFrame: true }),
          ...(tool === "codex" || tool === "antigravity" || tool === "router"
            ? { renderer: tool as MediaTool }
            : {}),
          ...(tool === "router" &&
            typeof model === "string" &&
            /^[a-z0-9.-]{1,100}$/.test(model) && { model }),
        };
      }
      const error = isRecord(reply) && typeof reply.error === "string" ? reply.error : "failed";
      const known = ["outcome_unknown", "budget_exceeded", "media_unavailable", "busy"];
      return {
        id,
        status: "failed",
        error: known.includes(error) ? error : "failed",
      };
    },
  };
}
