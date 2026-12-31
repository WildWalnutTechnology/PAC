// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- PAC jobs run outside the Effect runtime.
import {
  DEFAULT_MEDIA_GENERATION,
  LLM_API,
  MEDIA_GENERATION,
  type MediaGenerationInfo,
  type MediaGenerationPrice,
  type MediaGenerationPreferences,
  type MediaGenerationUpdate,
  type MediaKind,
  type MediaTool,
} from "@t3tools/pac-contracts";
import { botCapabilitiesForThread } from "../bots/capabilities.ts";
import { dispatchPaused, trackDispatch } from "../maintenance/dispatch.ts";
import {
  json,
  type PacCaller,
  type PacHttpRoute,
  type PacRuntimeContext,
  type PacTool,
} from "../module.ts";
import type { FilesService } from "../files/service.ts";
import type { PacToolkitService } from "../runtime.ts";
import { openPacDb } from "../store/sqlite.ts";
import { isRecord, PacHttpError, randomId, readBoundedJson, sha256 } from "../util.ts";
import { createAppArt } from "./art.ts";
import { createAppImages, ratioFields, readImageFile } from "./images.ts";
import type { mediaCli } from "./mediaCli.ts";

export type Invoke = (
  path: (typeof LLM_API)[keyof typeof LLM_API],
  input?: unknown,
) => Promise<unknown>;
type Models = MediaGenerationInfo["models"];
const modelId = (id: unknown): id is string =>
  typeof id === "string" && !isTool(id) && /^[a-z0-9.-]{1,100}$/.test(id);
const isTool = (v: unknown): v is MediaTool =>
  v === "codex" || v === "antigravity" || v === "router";
const isKind = (v: unknown): v is MediaKind => v === "image" || v === "video" || v === "audio";
function uniqueList<T>(list: unknown, valid: (item: unknown) => item is T): list is T[] {
  return (
    Array.isArray(list) &&
    list.length <= 32 &&
    new Set(list).size === list.length &&
    list.every(valid)
  );
}

function preferences(input: unknown): MediaGenerationPreferences {
  if (
    !isRecord(input) ||
    Object.keys(input).length !== 4 ||
    !uniqueList(input.image, isTool) ||
    !modelId(input.imageModel) ||
    (input.videoModel !== null && !modelId(input.videoModel)) ||
    (input.audioModel !== null && !modelId(input.audioModel))
  ) {
    throw new PacHttpError(400, "invalid_argument", "Invalid media generation preferences.");
  }
  const local = process.env.PAC_COMMUNITY === "1";
  return {
    image: local ? input.image.filter((tool) => tool !== "router") : input.image,
    imageModel: input.imageModel,
    videoModel: local ? null : input.videoModel,
    audioModel: local ? null : input.audioModel,
  };
}

function modelPrice(
  row: Record<string, unknown>,
  kind: MediaKind,
): MediaGenerationPrice | undefined {
  const valid = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
  const freeze = valid(row.freezeUsd) ? { freezeUsd: row.freezeUsd } : {};
  const price = (usd: unknown, unit: MediaGenerationPrice["unit"]) =>
    valid(usd) ? { usd, unit, ...freeze } : undefined;
  if (kind === "audio") return price(row.usdPerGeneration, "generation");
  if (row.usdPerUnit !== undefined) return price(row.usdPerUnit, "unit");

  const specs = isRecord(row.specs) ? row.specs : {};
  // Older catalogs list video tiers in the same order as the generation defaults.
  const defaultTier = (rates: unknown) => {
    if (!isRecord(rates)) return;
    const size = specs.defaultResolution ?? Object.keys(rates)[0];
    return typeof size === "string" && Object.hasOwn(rates, size) ? rates[size] : undefined;
  };
  if (kind === "image") {
    if (Array.isArray(specs.qualities)) return price(row.usdPerImage, "imageCap");
    return price(specs.prices === undefined ? row.usdPerImage : defaultTier(specs.prices), "image");
  }
  // Seedance's per-second field is a reservation, not the unit used for billing.
  if (specs.tokens !== undefined) return price(defaultTier(specs.tokens), "millionTokens");
  const rate = price(defaultTier(row.usdPerSecond), "second");
  const seconds = specs.defaultDuration;
  return rate &&
    typeof seconds === "number" &&
    Number.isInteger(seconds) &&
    seconds > 0 &&
    seconds <= 45
    ? { ...rate, seconds }
    : rate;
}

function parseCatalog(response: unknown) {
  if (!isRecord(response) || !Array.isArray(response.data)) {
    throw new PacHttpError(503, "unavailable", "Media model catalog unavailable.");
  }
  const models: Models = [];
  for (const row of response.data) {
    if (!isRecord(row) || !isKind(row.kind) || !modelId(row.id)) continue;
    const price = modelPrice(row, row.kind);
    models.push({
      id: row.id,
      kind: row.kind,
      available: row.available === undefined || row.available === true,
      ...(price ? { price } : {}),
      ...(price?.unit === "generation" ? { usdPerGeneration: price.usd } : {}),
    });
  }
  return models;
}

// Every Router image model accepts these.
const imageRatios = ["1:1", "16:9", "9:16", "4:3", "3:4"];
const requestFields = [
  "kind",
  "prompt",
  "lyrics",
  "is_instrumental",
  "aspect_ratio",
  "reference_paths",
];
const invalid = () =>
  new PacHttpError(
    400,
    "invalid_argument",
    "Supply a media kind and prompt. Lyrics and is_instrumental are for music only. aspect_ratio and reference_paths are for images only.",
  );
function mediaRequest(args: Record<string, unknown>) {
  const { kind, prompt, lyrics, is_instrumental, aspect_ratio, reference_paths } = args;
  if (
    !isKind(kind) ||
    typeof prompt !== "string" ||
    !prompt.trim() ||
    prompt.length > 4000 ||
    Object.keys(args).some((k) => !requestFields.includes(k)) ||
    (kind !== "image" && (aspect_ratio !== undefined || reference_paths !== undefined)) ||
    (aspect_ratio !== undefined &&
      (typeof aspect_ratio !== "string" || !imageRatios.includes(aspect_ratio))) ||
    (reference_paths !== undefined &&
      (!uniqueList(reference_paths, (path): path is string => typeof path === "string" && !!path) ||
        reference_paths.length < 1 ||
        reference_paths.length > 3)) ||
    (kind !== "audio" && (lyrics !== undefined || is_instrumental !== undefined)) ||
    (is_instrumental !== undefined && typeof is_instrumental !== "boolean") ||
    (lyrics !== undefined &&
      (typeof lyrics !== "string" || !lyrics.trim() || lyrics.length > 5000 || is_instrumental))
  )
    throw invalid();
  return { kind, prompt, lyrics, is_instrumental, aspect_ratio, reference_paths };
}

const owner = (caller: PacCaller) =>
  sha256(
    JSON.stringify(
      caller.sourceApp
        ? [caller.kind, caller.threadId, caller.botId, caller.sourceApp]
        : [caller.kind, caller.threadId, caller.botId],
    ),
  );
const unavailable = () =>
  new PacHttpError(
    503,
    "media_unavailable",
    "Check the enabled image tools or the selected PaxAI model in Media generation settings.",
  );
const jobPrefix = "pac-media-";
const revision = (prefs: MediaGenerationPreferences) => sha256(JSON.stringify(prefs));

export function createMediaGeneration(
  ctx: PacRuntimeContext,
  invoke: Invoke,
  cli: typeof mediaCli,
  billingSource: () => NonNullable<MediaGenerationInfo["billingSource"]>,
  request: typeof fetch = fetch,
) {
  const db = openPacDb(ctx.dataDir, "media.sqlite", "media", [
    `CREATE TABLE preferences (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
     CREATE TABLE jobs (id TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL,
       tool TEXT, path TEXT, router_id TEXT, model TEXT, error TEXT);`,
    (sql) => {
      // Legacy video tools all rendered via videoModel. Keep disabled categories off.
      const row = sql.prepare("SELECT value FROM preferences WHERE id=1").get();
      if (typeof row?.value !== "string") return;
      const old: unknown = JSON.parse(row.value);
      if (!isRecord(old) || !uniqueList(old.video, isTool) || !uniqueList(old.audio, modelId))
        return;
      const next = preferences({
        image: old.image,
        imageModel: old.imageModel,
        videoModel: old.video.length ? old.videoModel : null,
        audioModel: old.audio[0] ?? null,
      });
      sql.prepare("UPDATE preferences SET value=? WHERE id=1").run(JSON.stringify(next));
    },
  ]);
  // A restart must never resubmit a request whose provider receipt was not recorded.
  db.run(
    "UPDATE jobs SET error='outcome_unknown' WHERE router_id IS NULL AND path IS NULL AND error IS NULL",
  );
  db.run("DELETE FROM jobs WHERE expires<=?", Date.now());
  let closed = false;
  const running = new Map<string, Promise<void>>();
  let recent: { models: Models; until: number } | undefined;
  const local = process.env.PAC_COMMUNITY === "1";
  const catalog = async () => parseCatalog(await invoke(LLM_API.models));
  const read = () => {
    const row = db.get<{ value: string }>("SELECT value FROM preferences WHERE id=1");
    return preferences(row ? JSON.parse(row.value) : DEFAULT_MEDIA_GENERATION);
  };

  async function settings(change?: MediaGenerationUpdate): Promise<MediaGenerationInfo> {
    const update = change?.preferences;
    const [installed, models] = await Promise.all([
      cli.installed(ctx),
      local
        ? null
        : update && recent && recent.until > Date.now()
          ? recent.models
          : catalog().catch(() => null),
    ]);
    if (!update) recent = models ? { models, until: Date.now() + 60_000 } : undefined;
    const current = read();
    if (update) {
      const unknown = (kind: MediaKind) => {
        const key = `${kind}Model` as const;
        const id = update[key];
        return (
          id !== null &&
          id !== current[key] &&
          !models?.some((m) => m.kind === kind && m.id === id && m.available)
        );
      };
      if (unknown("image") || unknown("video") || unknown("audio")) {
        throw new PacHttpError(
          400,
          "invalid_argument",
          "Unknown media model. Refresh the model list.",
        );
      }
      db.transaction(() => {
        if (change?.revision !== revision(read()))
          throw new PacHttpError(409, "conflict", "Media settings changed. Refresh and try again.");
        db.run("INSERT OR REPLACE INTO preferences VALUES(1, ?)", JSON.stringify(update));
      });
    }
    return {
      revision: revision(update ?? current),
      preferences: update ?? current,
      installed,
      models: models ?? [],
      routerAvailable: models !== null,
      billingSource: billingSource(),
    };
  }

  const routes: PacHttpRoute[] = (["GET", "PUT"] as const).map((method) => ({
    method,
    path: MEDIA_GENERATION.preferences,
    auth: "session",
    async handle(req) {
      if (
        method === "PUT" &&
        !/^application\/json(?:;|$)/i.test(req.headers.get("content-type") ?? "")
      ) {
        throw new PacHttpError(415, "unsupported_media_type", "Expected JSON.");
      }
      let change: MediaGenerationUpdate | undefined;
      if (method === "PUT") {
        const body = await readBoundedJson(req, 8192);
        if (!isRecord(body) || Object.keys(body).length !== 2 || typeof body.revision !== "string")
          throw new PacHttpError(400, "invalid_argument", "Expected settings and their revision.");
        change = { revision: body.revision, preferences: preferences(body.preferences) };
      }
      return json(await settings(change), 200, { "cache-control": "no-store" });
    },
  }));

  function newJob(caller: PacCaller) {
    if (closed || dispatchPaused(ctx.dataDir))
      throw new PacHttpError(429, "busy", "Media generation is busy.");
    const id = jobPrefix + randomId(18);
    db.run("DELETE FROM jobs WHERE expires<=?", Date.now());
    db.run(
      "INSERT INTO jobs (id,owner,expires) VALUES(?,?,?)",
      id,
      owner(caller),
      Date.now() + 2 * 60 * 60 * 1000,
    );
    return id;
  }

  async function submit(
    id: string,
    kind: MediaKind,
    model: string,
    fields: Record<string, unknown>,
  ) {
    if (closed) throw unavailable();
    const job = await invoke(LLM_API[kind], { model, ...fields }).catch((error: unknown) => {
      if (error instanceof PacHttpError && error.status < 500) throw error;
      throw new PacHttpError(
        503,
        "outcome_unknown",
        "Generation may have started. Do not resubmit.",
      );
    });
    if (!isRecord(job) || typeof job.id !== "string" || !job.id || job.status !== "pending") {
      throw new PacHttpError(
        503,
        "outcome_unknown",
        "Missing generation receipt. Do not resubmit.",
      );
    }
    if (closed) throw new PacHttpError(503, "outcome_unknown", "Do not resubmit.");
    db.run("UPDATE jobs SET tool='router', router_id=?, model=? WHERE id=?", job.id, model, id);
    return {
      id,
      status: "pending",
      tool: "router",
      model,
      renderer: "router",
      poll: "pac_llm_status",
    };
  }

  // Keep the upstream id private even for direct Router calls. A thread or BOT
  // with access to the same account must not be able to poll another's job.
  async function direct(
    caller: PacCaller,
    kind: MediaKind,
    model: string,
    fields: Record<string, unknown>,
  ) {
    const id = newJob(caller);
    const release = trackDispatch(ctx.dataDir, "apps");
    try {
      return await submit(id, kind, model, fields);
    } catch (error) {
      if (!closed) db.run("DELETE FROM jobs WHERE id=?", id);
      throw error;
    } finally {
      release();
    }
  }

  async function available(kind: MediaKind, id: string) {
    const models = await catalog();
    return models.some((m) => m.kind === kind && m.id === id && m.available);
  }

  async function runImage(
    id: string,
    prompt: string,
    tools: MediaTool[],
    model: string,
    ratio: string | undefined,
  ) {
    for (const tool of tools) {
      if (closed) return;
      if (tool === "router") {
        // Only the read-only catalog lookup can fail over. Never retry the POST.
        if (!(await available("image", model).catch(() => false))) continue;
        await submit(id, "image", model, {
          prompt,
          ...(ratio ? ratioFields(model, ratio) : {}),
        });
      } else {
        const result = await cli.run(
          ctx,
          tool,
          ratio ? `${prompt}\n\nAspect ratio: ${ratio}.` : prompt,
        );
        if (closed) return;
        if (result.kind === "unavailable") continue;
        db.run("UPDATE jobs SET tool=?, path=? WHERE id=?", tool, result.path, id);
      }
      return;
    }
    throw unavailable();
  }

  function orderedImage(
    caller: PacCaller,
    prompt: string,
    tools: MediaTool[],
    model: string,
    ratio: string | undefined,
  ) {
    // A native image can take longer than the MCP client's request timeout.
    if (running.size >= 4) throw new PacHttpError(429, "busy", "Media generation is busy.");
    const id = newJob(caller);
    const release = trackDispatch(ctx.dataDir, "apps");
    const work = runImage(id, prompt, tools, model, ratio)
      .catch((error: unknown) => {
        const code = error instanceof PacHttpError ? error.code : "outcome_unknown";
        if (!closed) db.run("UPDATE jobs SET error=? WHERE id=?", code, id);
      })
      .catch(() => ctx.log.error("Unable to record media job outcome."))
      .finally(() => {
        running.delete(id);
        release();
      });
    running.set(id, work);
    return { id, status: "pending" as const, poll: "pac_llm_status" as const };
  }

  const tool: PacTool = {
    name: "pac_media_generate",
    description: local
      ? "Generate images with a configured CLI. This may use provider credits. Poll pac_llm_status with the returned id. Never resubmit on timeout."
      : "Generate images in the configured tool order. For images, aspect_ratio sets the shape and reference_paths (local files) keeps a subject or style. Codex and Antigravity are image-only. Send video and music prompts directly to the selected PaxAI model. May spend CLI or PAC Router credits. For audio supply a music description, optional lyrics or is_instrumental. Poll pac_llm_status with the returned id until complete. Never resubmit on timeout.",
    keywords: [
      "媒体生成",
      "生成图片",
      "生图",
      "画图",
      "生成视频",
      "生视频",
      "生成音频",
      "音乐",
      "歌曲",
      "配乐",
      "作曲",
      "PaxAI",
      "Suno",
      "MiniMax",
      "Codex",
      "Antigravity",
    ],
    core: true,
    readOnly: false,
    approval: "always",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["kind", "prompt"],
      properties: {
        kind: { type: "string", enum: local ? ["image"] : ["image", "video", "audio"] },
        prompt: { type: "string", minLength: 1, maxLength: 4000 },
        lyrics: { type: "string", minLength: 1, maxLength: 5000 },
        is_instrumental: { type: "boolean" },
        aspect_ratio: { type: "string", enum: imageRatios },
        reference_paths: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          maxItems: 3,
        },
      },
    },
    async handler(args, caller) {
      const { kind, prompt, lyrics, is_instrumental, aspect_ratio, reference_paths } =
        mediaRequest(args);
      const ratio = typeof aspect_ratio === "string" ? aspect_ratio : undefined;
      const prefs = read();
      const model = prefs[`${kind}Model`];
      if (!model || (kind === "image" && !prefs.image.length))
        throw new PacHttpError(
          403,
          "media_disabled",
          "Generation is disabled for this media kind.",
        );
      const selected = caller.threadId ? botCapabilitiesForThread(caller.threadId) : undefined;
      if (
        (selected && !selected.tools.includes("pac_llm_status")) ||
        ctx.getService<PacToolkitService>("toolkit")?.isEnabled?.("pac_llm_status", caller) ===
          false
      )
        throw new PacHttpError(
          403,
          "status_disabled",
          "Enable pac_llm_status to receive generated media.",
        );
      if (dispatchPaused(ctx.dataDir))
        throw new PacHttpError(429, "busy", "Media generation is busy.");
      if (kind === "audio") {
        const compatible =
          model === "minimax-music3"
            ? prompt.length <= 2000 &&
              (!lyrics || lyrics.length <= 3500) &&
              (is_instrumental !== false || !!lyrics)
            : prompt.length <= (lyrics ? 1000 : 3000);
        if (!compatible)
          throw new PacHttpError(
            400,
            "invalid_argument",
            "Check the prompt and lyrics limits of your selected music model. MiniMax vocals require lyrics.",
          );
      }
      if (Array.isArray(reference_paths)) {
        // Only Router models take reference files.
        if (!prefs.image.includes("router") || !(await available("image", model)))
          throw new PacHttpError(
            503,
            "media_unavailable",
            "Reference pictures need PAC Router enabled for images in Media generation settings.",
          );
        const files = ctx.getService<FilesService>("files");
        if (!files) throw new PacHttpError(503, "files_unavailable", "Files are unavailable.");
        const pictures = await Promise.all(
          reference_paths.map(async (path: string) =>
            readImageFile((await files.resolveForCaller(path, caller, "read")).abs),
          ),
        );
        const urls = await Promise.all(
          pictures.map((file) => images.upload(file.bytes, file.mimeType)),
        );
        return direct(caller, "image", model, {
          prompt,
          ...ratioFields(model, ratio ?? "1:1"),
          mode: "image-to-image",
          reference_image_urls: urls,
        });
      }
      if (kind !== "image" || (prefs.image.length === 1 && prefs.image[0] === "router")) {
        if (!(await available(kind, model)))
          throw new PacHttpError(
            503,
            "media_unavailable",
            "Selected PaxAI model unavailable. Choose another model in Media generation settings.",
          );
        return direct(
          caller,
          kind,
          model,
          kind === "audio"
            ? { prompt, lyrics, is_instrumental }
            : { prompt, ...(ratio ? ratioFields(model, ratio) : {}) },
        );
      }

      return orderedImage(caller, prompt, prefs.image, model, ratio);
    },
  };

  async function status(id: string, caller: PacCaller) {
    if (!id.startsWith(jobPrefix)) return invoke(LLM_API.status, { id });
    const work = running.get(id);
    if (work) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const pending = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 2000);
      });
      await Promise.race([work, pending]).finally(() => clearTimeout(timer));
    }
    const row = db.get<{
      tool: string | null;
      path: string | null;
      router_id: string | null;
      model: string | null;
      error: string | null;
    }>("SELECT * FROM jobs WHERE id=? AND owner=? AND expires>?", id, owner(caller), Date.now());
    if (!row) throw new PacHttpError(404, "missing_job", "Unknown or expired media job.");
    if (row.error) return { id, status: "failed", error: row.error, retry: false };
    if (row.path) return { id, status: "completed", tool: row.tool, data: [{ path: row.path }] };
    if (!row.router_id)
      return running.has(id)
        ? { id, status: "pending" }
        : { id, status: "failed", error: "outcome_unknown", retry: false };
    const reply = await invoke(LLM_API.status, { id: row.router_id });
    if (!isRecord(reply)) throw unavailable();
    return { ...reply, id, tool: row.tool, model: row.model, renderer: "router" };
  }

  const images = createAppImages({
    invoke,
    request,
    defaultModel: () => read().imageModel,
    enabled: () => read().image.length > 0,
    beginSvg: () => {
      if (closed || dispatchPaused(ctx.dataDir))
        throw new PacHttpError(429, "busy", "Media generation is busy.");
      return trackDispatch(ctx.dataDir, "apps");
    },
    direct,
    status,
  });

  return {
    routes,
    tool,
    status,
    images: {
      ...images,
      art: createAppArt({
        ctx,
        invoke,
        request,
        images,
        direct,
        orderedImage,
        status,
        preferences: () => {
          const prefs = read();
          return { ...prefs, revision: revision(prefs) };
        },
        installed: () => cli.installed(ctx),
      }),
    },
    close() {
      closed = true;
      db.close();
    },
  };
}
