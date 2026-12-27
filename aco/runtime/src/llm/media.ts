// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- PAC jobs run outside the Effect runtime.
import {
  DEFAULT_MEDIA_GENERATION,
  MEDIA_GENERATION,
  type MediaGenerationInfo,
  type MediaGenerationPreferences,
  type MediaGenerationUpdate,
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
import type { PacToolkitService } from "../runtime.ts";
import { openPacDb } from "../store/sqlite.ts";
import { isRecord, PacHttpError, randomId, readBoundedJson, sha256 } from "../util.ts";
import type { mediaCli } from "./mediaCli.ts";

const modelId = (id: unknown): id is string =>
  typeof id === "string" && !isTool(id) && /^[a-z0-9.-]{1,100}$/.test(id);
const isTool = (v: unknown): v is MediaTool =>
  v === "codex" || v === "antigravity" || v === "router";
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
  return {
    image: input.image.filter((tool) => tool !== "router"),
    imageModel: input.imageModel,
    videoModel: null,
    audioModel: null,
  };
}

const imageRatios = ["1:1", "16:9", "9:16", "4:3", "3:4"];
function mediaRequest(args: Record<string, unknown>) {
  const { kind, prompt, aspect_ratio } = args;
  if (
    kind !== "image" ||
    typeof prompt !== "string" ||
    !prompt.trim() ||
    prompt.length > 4000 ||
    Object.keys(args).some((k) => !["kind", "prompt", "aspect_ratio"].includes(k)) ||
    (aspect_ratio !== undefined &&
      (typeof aspect_ratio !== "string" || !imageRatios.includes(aspect_ratio)))
  )
    throw new PacHttpError(400, "invalid_argument", "Supply a text prompt for an image.");
  return { prompt, ratio: aspect_ratio };
}

const owner = (caller: PacCaller) =>
  sha256(JSON.stringify([caller.kind, caller.threadId, caller.botId]));
const unavailable = () =>
  new PacHttpError(
    503,
    "media_unavailable",
    "Install and sign in to an enabled image CLI on this host.",
  );
const jobPrefix = "pac-media-";
const revision = (prefs: MediaGenerationPreferences) => sha256(JSON.stringify(prefs));

export function createMediaGeneration(ctx: PacRuntimeContext, cli: typeof mediaCli) {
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
  const read = () => {
    const row = db.get<{ value: string }>("SELECT value FROM preferences WHERE id=1");
    return preferences(row ? JSON.parse(row.value) : DEFAULT_MEDIA_GENERATION);
  };

  async function settings(change?: MediaGenerationUpdate): Promise<MediaGenerationInfo> {
    const update = change?.preferences;
    const installed = await cli.installed(ctx);
    const current = read();
    if (update) {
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
      models: [],
      routerAvailable: false,
      billingSource: "none",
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

  async function runImage(
    id: string,
    prompt: string,
    tools: MediaTool[],
    ratio: string | undefined,
  ) {
    for (const tool of tools) {
      if (closed) return;
      if (tool === "router") continue;
      const result = await cli.run(
        ctx,
        tool,
        ratio ? `${prompt}\n\nAspect ratio: ${ratio}.` : prompt,
      );
      if (closed) return;
      if (result.kind === "unavailable") continue;
      db.run("UPDATE jobs SET tool=?, path=? WHERE id=?", tool, result.path, id);
      return;
    }
    throw unavailable();
  }

  const tool: PacTool = {
    name: "pac_media_generate",
    description:
      "Generate one image using a CLI signed in on this host. The user's own subscription or credits may be used. Poll pac_llm_status with the returned id. Never resubmit on timeout.",
    keywords: ["生成图片", "生图", "画图", "Codex", "Antigravity"],
    core: true,
    readOnly: false,
    approval: "always",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["kind", "prompt"],
      properties: {
        kind: { type: "string", enum: ["image"] },
        prompt: { type: "string", minLength: 1, maxLength: 4000 },
        aspect_ratio: { type: "string", enum: imageRatios },
      },
    },
    async handler(args, caller) {
      const { prompt, ratio } = mediaRequest(args);
      const prefs = read();
      if (!prefs.image.length)
        throw new PacHttpError(403, "media_disabled", "Image generation is disabled.");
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
      // A native image can take longer than the MCP client's request timeout.
      if (running.size >= 4) throw new PacHttpError(429, "busy", "Media generation is busy.");
      const id = newJob(caller);
      const release = trackDispatch(ctx.dataDir, "apps");
      const work = runImage(id, prompt, prefs.image, ratio)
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
      return { id, status: "pending", poll: "pac_llm_status" };
    },
  };

  async function status(id: string, caller: PacCaller) {
    if (!id.startsWith(jobPrefix)) throw new PacHttpError(404, "missing_job", "Unknown image job.");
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
      error: string | null;
    }>("SELECT * FROM jobs WHERE id=? AND owner=? AND expires>?", id, owner(caller), Date.now());
    if (!row) throw new PacHttpError(404, "missing_job", "Unknown or expired media job.");
    if (row.error) return { id, status: "failed", error: row.error, retry: false };
    if (row.path) return { id, status: "completed", tool: row.tool, data: [{ path: row.path }] };
    return running.has(id)
      ? { id, status: "pending" }
      : { id, status: "failed", error: "outcome_unknown", retry: false };
  }

  return {
    routes,
    tool,
    status,
    close() {
      closed = true;
      db.close();
    },
  };
}
