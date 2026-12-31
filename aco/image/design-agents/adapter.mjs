// Preloaded only in the pinned Open Design 0.27.1 daemon. Keep all provider
// dispatch and static bundle adaptations inside this read-only container.
import * as NodeModule from "node:module";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeReadline from "node:readline";
import { AGENT_DEFS } from "/app/apps/daemon/dist/runtimes/registry.js";
import { IMAGE_MODELS, VIDEO_MODELS, MEDIA_PROVIDERS } from "/app/apps/daemon/dist/media/models.js";
import {
  installAssets as installClient,
  imageModel,
  imageProvider,
  videoModel,
  selectedMediaModel,
} from "./assets.mjs";
import { projectMedia } from "./files.mjs";
import { mediaPayload } from "./media.mjs";

const providers = JSON.parse(NodeFS.readFileSync(new URL("./providers.json", import.meta.url)));
// Keep the direct adapter for existing Router runs. It isn't an installed CLI.
providers.push(["pac-router", "pac-router", "PAC Router"]);
for (const [id, bin, name] of providers) {
  const definition = {
    id,
    bin,
    name: id === "pacli" ? "PACLI" : name,
    versionArgs: ["--version"],
    versionProbeTimeoutMs: 15000,
    fallbackModels: id === "pac-router" ? [] : [{ id: "default", label: "Default" }],
    ...(["cursor-agent", "kiro-cli", "fx"].includes(bin)
      ? { authProbe: { args: ["auth", "status"], timeoutMs: 15000 } }
      : {}),
    supportsCustomModel: true,
    streamFormat: "plain",
    promptViaStdin: true,
    buildArgs: (_prompt, images, _dirs, options) => [
      "--pac-design",
      ...(id === "pac-router" && images?.length ? ["--pac-images", JSON.stringify(images)] : []),
      ...(options?.model ? ["--model", options.model] : []),
    ],
  };
  if (id === "pac-router") {
    definition.fetchModels = async () => {
      const { out, vision = [] } = await request({ op: "text-models", details: true });
      return out.trim()
        ? out
            .trim()
            .split("\n")
            .map((id) => ({
              id,
              label: vision.includes(id) ? id + " · Vision" : id,
            }))
        : null;
    };
  }
  const index = AGENT_DEFS.findIndex((agent) => agent.id === id);
  if (index >= 0) AGENT_DEFS.splice(index, 1);
  if (id === "pacli") AGENT_DEFS.unshift(definition);
  else AGENT_DEFS.push(definition);
}
// Upstream also finds the OpenCode wrapper via its bundled companion lookup.
// That second adapter uses an incompatible command and event protocol.
const byok = AGENT_DEFS.findIndex((agent) => agent.id === "byok-opencode");
if (byok >= 0) AGENT_DEFS.splice(byok, 1);
for (const def of AGENT_DEFS) {
  // The upstream Codex and Claude definitions otherwise inspect the
  // container's empty home and suggest their bundled, outdated model ids.
  if (
    def.id === "claude" ||
    def.id === "codex" ||
    providers.some(([id]) => id === def.id && id !== "pac-router")
  ) {
    def.pacCli = true;
    def.fallbackModels = [{ id: "default", label: "Default (CLI config)" }];
    def.fetchModels = async () => {
      const { models } = await request({ op: "models", agent: def.bin, details: true });
      return models;
    };
  }
  if (def.id === "claude" || def.id === "codex") {
    // A first scan can start all of the host CLIs at once.
    def.versionProbeTimeoutMs = 15000;
    if (def.authProbe) def.authProbe.timeoutMs = 15000;
    def.resumesSessionViaCli = false;
    def.supportsImagePaths = false;
  }
}

for (const model of [...IMAGE_MODELS, ...VIDEO_MODELS]) delete model.default;
IMAGE_MODELS.unshift(imageModel);
VIDEO_MODELS.unshift(videoModel);
MEDIA_PROVIDERS.unshift(imageProvider);

async function request(task) {
  const socket = NodeNet.connect("/tmp/pac-design.sock");
  socket.setTimeout(
    task.op === "models"
      ? 15000
      : task.op === "media-models" || task.op === "text-models"
        ? 6500
        : task.op === "video"
          ? 1810000
          : 430000,
    () => socket.destroy(),
  );
  try {
    socket.write(JSON.stringify(task) + "\n");
    for await (const line of NodeReadline.createInterface({ input: socket })) {
      const result = JSON.parse(line);
      if (result.exit !== 0) throw Error(result.err || "PAC Router unavailable");
      return result;
    }
    throw Error("PAC Router disconnected");
  } finally {
    socket.destroy();
  }
}

// Keep the static picker and daemon registries on the same account snapshot.
// Do not block process startup on a Router outage. GETs can retry discovery.
// The host revalidates every submission against a fresh account response.
let current = { image: [], video: [] };
let expires = 0;
let loading;
async function refresh() {
  if (Date.now() < expires) return current;
  loading ??= request({ op: "media-models" })
    .then(({ catalog }) => {
      for (const [models, list, placeholder] of [
        [IMAGE_MODELS, catalog.image, imageModel],
        [VIDEO_MODELS, catalog.video, videoModel],
      ]) {
        const existing = models.filter((m) => m.provider !== "pac-router");
        models.splice(0, models.length, ...(list.length ? list : [placeholder]), ...existing);
      }
      expires = Date.now() + 30000;
      current = catalog;
      return current;
    })
    .catch(() => {
      expires = Date.now() + 3000;
      return current;
    })
    .finally(() => {
      loading = undefined;
    });
  return loading;
}

export function installAssets(app, dir) {
  installClient(app, dir, refresh);
}

// Files stay out of the bounded control channel. Stream large project
// references straight to the signed PUT without an account header.
export async function renderMedia(ctx) {
  const video = ctx.surface === "video";
  const videos = projectMedia(ctx.directory, ctx.pacVideos, "videos");
  const audios = projectMedia(ctx.directory, ctx.pacAudios, "audios");
  const task = {
    op: ctx.surface,
    model: ctx.model,
    prompt: ctx.prompt,
    aspect: ctx.aspect,
    mode: ctx.pacMode,
    draft: ctx.pacDraft,
    draftId: ctx.pacDraftId,
    audio: ctx.pacAudio,
    resolution: ctx.resolution,
    length: ctx.length,
  };
  // Reject incompatible modes and excess inputs before uploading any bytes.
  mediaPayload(task, await refresh(), ctx.imageRefs, videos, audios);
  async function uploadAll(items) {
    const urls = [];
    for (const image of items) {
      const { upload, reference } = await request({ op: "upload", mime: image.mime });
      const response = await fetch(upload, {
        method: "PUT",
        redirect: "error",
        signal: AbortSignal.timeout(120000),
        headers: { "content-type": image.mime },
        body: image.file
          ? await NodeFS.openAsBlob(image.file, { type: image.mime })
          : Buffer.from(image.dataUrl.slice(image.dataUrl.indexOf(",") + 1), "base64"),
      });
      if (!response.ok) throw Error("PAC Router media upload failed");
      urls.push(reference);
    }
    return urls;
  }
  const { url, draftId } = await request({
    ...task,
    references: await uploadAll(ctx.imageRefs),
    videos: await uploadAll(videos),
    audios: await uploadAll(audios),
  });
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(120000) });
  const type = response.headers.get("content-type")?.split(";")[0];
  if (!response.ok || (video ? type !== "video/mp4" : !/^image\/(png|jpeg|webp)$/i.test(type)))
    throw Error("PAC Router returned invalid media");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || (video && bytes.toString("ascii", 4, 8) !== "ftyp"))
    throw Error("Invalid PAC Router result");
  return { bytes, draftId };
}

// Use the media pipeline directly only for a first, unambiguous media brief.
// Follow-ups use the selected agent with the same per-run model grants.
export function forRun(def, body, run, project) {
  if (!def) return def;
  const policy = run?.mediaExecution;
  const meta = project?.metadata;
  const image = selectedMediaModel(meta, policy, "image");
  const video = selectedMediaModel(meta, policy, "video");
  const attached = Array.isArray(body.attachments)
    ? body.attachments
        .filter(
          (path) =>
            typeof path === "string" &&
            path.length < 1024 &&
            !path.startsWith("/") &&
            !path.split("/").includes("..") &&
            /\.(png|jpe?g|webp|gif)$/i.test(path),
        )
        .slice(0, 7)
    : [];
  const env = {
    ...def.env,
    PAC_DESIGN_IMAGE_MODEL: image,
    PAC_DESIGN_VIDEO_MODEL: video,
    ...(def.id === "pac-router" && { PAC_DESIGN_PROMPT_IMAGES: JSON.stringify(attached) }),
    PAC_DESIGN_MEDIA_OPTIONS: JSON.stringify({
      kind: meta?.kind,
      draft: meta?.pacMedia?.draft === true ? true : undefined,
      // A saved finalization is a one-time explicit action. Never replay its id on follow-ups.
      draftId:
        !body.priorTranscript?.length && typeof meta?.pacMedia?.draftId === "string"
          ? meta.pacMedia.draftId.slice(0, 161)
          : undefined,
      aspect: meta?.kind === "video" ? meta.videoAspect : meta?.imageAspect,
      length: meta?.kind === "video" ? meta.videoLength : undefined,
      audio: typeof meta?.pacMedia?.audio === "boolean" ? meta.pacMedia.audio : undefined,
      mode: typeof meta?.pacMedia?.mode === "string" ? meta.pacMedia.mode : undefined,
      resolution:
        typeof meta?.pacMedia?.resolution === "string" ? meta.pacMedia.resolution : undefined,
    }),
  };
  const prompt = typeof body.currentPrompt === "string" ? body.currentPrompt.trim() : "";
  const isVideo = meta?.kind === "video";
  const selected = (isVideo ? VIDEO_MODELS : IMAGE_MODELS).find(
    (m) => m.provider === "pac-router" && m.id === (isVideo ? video : image),
  );
  const files = [...new Set([...(body.attachments ?? []), ...(body.imagePaths ?? [])])];
  const filter = (re) => files.filter((path) => typeof path === "string" && re.test(path));
  const images = filter(/\.(png|jpe?g|webp|gif)$/i);
  const videos = isVideo ? filter(/\.(mp4|mov|webm)$/i) : [];
  const audios = isVideo ? filter(/\.(mp3|wav|m4a|aac|ogg|flac)$/i) : [];
  if (
    (!isVideo && meta?.kind !== "image") ||
    !selected ||
    !policy?.allowedSurfaces?.includes(meta.kind) ||
    !prompt ||
    prompt.length > 4000 ||
    body.priorTranscript?.length ||
    body.commentAttachments?.length ||
    files.length !== images.length + videos.length + audios.length ||
    body.sessionMode !== "design"
  )
    // Plain wrappers can remain silent through a CLI turn and its following
    // media task. Keep the daemon's watchdog and project grant valid for both.
    return {
      ...def,
      env,
      ...(def.id === "claude" || def.id === "codex" || providers.some(([id]) => id === def.id)
        ? { inactivityTimeoutMs: (video ? 51 : image ? 25 : 16) * 60 * 1000 }
        : {}),
    };
  return {
    env,
    id: "pac-" + meta.kind,
    name: selected.label,
    bin: "pac-" + meta.kind,
    inactivityTimeoutMs: (isVideo ? 35 : 10) * 60 * 1000,
    versionArgs: ["--version"],
    streamFormat: "plain",
    promptViaStdin: true,
    fallbackModels: [],
    buildArgs: () => [
      "--media",
      JSON.stringify({
        aspect: isVideo ? meta.videoAspect || "16:9" : meta.imageAspect || "1:1",
        length: isVideo ? meta.videoLength : undefined,
        images,
        videos,
        audios,
      }),
    ],
    encodeStdinPrompt: () => prompt,
  };
}

// This version has no public media plugin API. Reuse its normal task, file,
// policy and error handling and replace the PAC renderers only.
// The boot scan and picker can overlap. Keep the number of concurrent
// Node wrappers below both the container memory budget and socket limit.
const probes = new Map();
const waiting = [];
let active = 0;
export function probeOnce(id, probe) {
  if (probes.has(id)) return probes.get(id);
  const result = (async () => {
    if (active >= 4) await new Promise((resolve) => waiting.push(resolve));
    else active++;
    try {
      return await probe();
    } finally {
      probes.delete(id);
      if (waiting.length) waiting.shift()();
      else active--;
    }
  })();
  probes.set(id, result);
  return result;
}

const patches = new Map([
  [
    "runtimes/detection.js",
    [
      "return await probe(def, configuredEnv);",
      "return await pac.probeOnce(def.id, () => probe(def, configuredEnv));",
    ],
  ],
  ["server.js", ["app.use(express.static(staticDir));", "pac.installAssets(app, staticDir);"]],
  [
    "routes/media.js",
    [
      "resolution: typeof req.body?.resolution",
      "pacDraft: req.body?.pacDraft, pacDraftId: req.body?.pacDraftId, pacMode: req.body?.pacMode, pacVideos:req.body?.pacVideos, pacAudios:req.body?.pacAudios, pacAudio:req.body?.pacAudio, ",
    ],
  ],
  [
    "media/index.js",
    [
      "if (def.provider === 'openai'",
      `if (def.provider === 'pac-router') {
    const result = await pac.renderMedia({...ctx, directory:dir, pacDraft:args.pacDraft, pacDraftId:args.pacDraftId, pacMode: args.pacMode, pacVideos:args.pacVideos, pacAudios:args.pacAudios, pacAudio:args.pacAudio});
    bytes = result.bytes;
    suggestedExt = surface === 'video' ? '.mp4' : sniffImageExt(bytes);
    providerNote = result.draftId ? 'Seedance draft ' + result.draftId : def.label;
  } else`,
    ],
  ],
]);
NodeModule.registerHooks({
  load(url, context, next) {
    const result = next(url, context);
    const patch = patches.get(url.replace("file:///app/apps/daemon/dist/", ""));
    if (!patch) return result;
    const [marker, prefix] = patch;
    let source = result.source.toString();
    if (url.endsWith("/media/index.js")) {
      const lengths = "? def.provider === 'vela'";
      if (!source.includes(lengths)) throw Error("Unsupported Open Design video duration");
      source = source.replace(
        lengths,
        "? def.provider === 'vela' || def.provider === 'pac-router'",
      );
      const failure = "if (def.provider === 'hyperframes' || def.provider === 'vela')";
      if (!source.includes(failure)) throw Error("Unsupported Open Design media handler");
      source = source.replace(failure, "if (def.provider === 'pac-router') throw err; " + failure);
    }
    if (url.endsWith("/server.js")) {
      const runMarker = "const def = applyCodexTransportOverride(getAgentDef(agentId));";
      if (!source.includes(runMarker)) throw Error("Unsupported Open Design run handler");
      source = source.replace(
        runMarker,
        "const def = pac.forRun(applyCodexTransportOverride(getAgentDef(agentId)),chatBody,run,projectId && getProject(db,projectId));",
      );
    }
    if (!source.includes(marker)) throw Error("Unsupported Open Design build");
    return {
      ...result,
      source:
        "import * as pac from " +
        JSON.stringify(import.meta.url) +
        ";\n" +
        source.replace(marker, url.endsWith("/detection.js") ? prefix : prefix + " " + marker),
    };
  },
});
