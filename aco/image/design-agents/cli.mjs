#!/usr/local/bin/node
// Open Design calls this entry point inside the container. No login data travels over the link.
import * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeFS from "node:fs";
import { call, mediaGrant, parseActions, promptImages } from "./files.mjs";
const agent = NodePath.basename(process.argv[1]);
const args = process.argv.slice(2);
const plain = args[0] === "--pac-design";
// Only a project run may request actions. A fresh ID binds the entire
// structured reply to this turn, so quoted examples remain ordinary text.
const requestId = plain && process.env.OD_TOOL_TOKEN ? crypto.randomUUID() : undefined;
let reply = "";
const showDraft = (id) => console.log("Seedance 草稿 ID · Draft ID `" + id + "`\n");
let op;
let prompt = "";
if (agent === "pac-router" && args[0] === "--version") {
  console.log("PAC Router adapter 1.0.0");
  process.exit(0);
}
// A daemon running during an ACO upgrade still has the old adapter in memory.
const legacyImage = agent === "pac-image" && args[0] === "--image";
if (legacyImage || ((agent === "pac-image" || agent === "pac-video") && args[0] === "--media")) {
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) prompt += chunk;
  const { aspect, length, images, videos, audios } = legacyImage
    ? { aspect: args[1], images: [] }
    : JSON.parse(args[1]);
  const video = agent === "pac-video";
  const relative = (path) => NodePath.relative(process.cwd(), NodePath.resolve(path));
  const path = await call(
    video ? "generate_video" : "generate_image",
    {
      prompt,
      aspect,
      length,
      images: images.map(relative),
      videos: videos?.map(relative),
      audios: audios?.map(relative),
      path: (video ? "video-" : "image-") + Date.now() + (video ? ".mp4" : ".png"),
    },
    showDraft,
  );
  console.log(video ? "[Video](" + path + ")" : "![Image](" + path + ")");
  process.exit(0);
}
if (args[0] === "--list-models") op = "models";
else if (args[0] === "--version") op = "version";
else if (args[1] === "status") op = "status";
else if (args.includes("--help")) {
  console.log("PAC local design agent");
  process.exit(0);
} else if (agent === "claude" && args[0] === "-p" && args.includes("stream-json")) {
  op = "generate";
  for await (const line of NodeReadline.createInterface({ input: process.stdin })) {
    const entry = JSON.parse(line);
    if (entry.type !== "user") continue;
    const content = entry.message?.content;
    prompt =
      typeof content === "string"
        ? content
        : content
            .filter((p) => p.type === "text")
            .map((p) => p.text)
            .join("\n");
    break;
  }
} else if (plain || (agent === "codex" && args[0] === "exec")) {
  op = "generate";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) prompt += chunk;
  if (plain) {
    prompt +=
      "\nOpen Design one-shot mode. Do not run commands or access host files. Reply normally to questions, explanations and code examples.";
    if (requestId) {
      prompt +=
        '\nOnly to save requested deliverables, reply with exactly one JSON object, without markdown or prose. Use project-relative paths and up to 12 calls. Format: {"request":"' +
        requestId +
        '","calls":[{"tool":"write_file","path":"index.html","content":"complete file contents"}]}.';
      if (process.env.PAC_DESIGN_IMAGE_MODEL || process.env.PAC_DESIGN_VIDEO_MODEL) {
        prompt +=
          ' Only for requested generation, include at most one billed media call in the batch. Set optional "images" to an array of project-relative reference image paths.';
        if (process.env.PAC_DESIGN_IMAGE_MODEL)
          prompt +=
            ' Image call: {"tool":"generate_image","path":"image.png","prompt":"image description"}.';
        if (process.env.PAC_DESIGN_VIDEO_MODEL)
          prompt +=
            ' Video call: {"tool":"generate_video","path":"video.mp4","prompt":"video description"}. Use the selected project settings. Optional "videos" and "audios" arrays contain project-relative paths for video and audio references.';
      }
    }
  }
} else process.exit(1);
const model = args.includes("--model") ? args[args.indexOf("--model") + 1] : undefined;
const socket = NodeNet.connect("/tmp/pac-design.sock");
process.exitCode = 1;
socket.on("error", () => {
  console.error("Cannot connect to the PAC CLI. Reopen Open Design.");
  process.exit(1);
});
// Native MCP children are spawned separately. Share the daemon's run-scoped
// tool grant only inside this container, never with the host or CLI.
let grantId;
if (!plain && op === "generate" && process.env.OD_TOOL_TOKEN) {
  grantId = crypto.randomUUID();
  const file = "/tmp/pac-grant-" + grantId;
  NodeFS.writeFileSync(file, JSON.stringify(mediaGrant()), { flag: "wx", mode: 0o600 });
  process.on("exit", () => NodeFS.rmSync(file, { force: true }));
}
// Onboarding automatically probes the first runtime. Check account model
// availability there without creating a billable completion.
const checking = /^\/tmp\/od-conn-test-[a-zA-Z0-9]{6}$/.test(process.cwd());
const checkingPacli = checking && plain && agent === "pacli";
// The pinned daemon ships ffmpeg. Pass bytes only, with a fixed image
// decoder and no network/file input. Only chat receives the preview.
function thumbnail(data, mime, budget) {
  const decoder = {
    "image/png": "png",
    "image/jpeg": "mjpeg",
    "image/webp": "webp",
    "image/gif": "gif",
  }[mime];
  if (!decoder) return;
  const ffmpeg = NodeModule.createRequire("/app/apps/daemon/package.json")(
    "@ffmpeg-installer/ffmpeg",
  ).path;
  for (const edge of [1440, 768, 384]) {
    const preview = NodeChildProcess.spawnSync(
      ffmpeg,
      [
        "-v",
        "error",
        "-max_alloc",
        "134217728",
        "-protocol_whitelist",
        "pipe",
        "-threads",
        "1",
        "-f",
        "image2pipe",
        "-c:v",
        decoder,
        "-i",
        "pipe:0",
        "-frames:v",
        "1",
        "-vf",
        "scale='min(" + edge + ",iw)':'min(" + edge + ",ih)':force_original_aspect_ratio=decrease",
        "-f",
        "image2pipe",
        "-c:v",
        "mjpeg",
        "-q:v",
        "5",
        "-threads",
        "1",
        "pipe:1",
      ],
      { input: data, env: {}, timeout: 5000, killSignal: "SIGKILL", maxBuffer: 2 * 1024 * 1024 },
    );
    if (preview.status === 0 && preview.stdout?.length && preview.stdout.length <= budget)
      return preview.stdout;
  }
}
const mediaProject = Boolean(requestId && ["image", "video"].includes(mediaGrant().options?.kind));
let images;
if (agent === "pac-router" && !checking && requestId) {
  const paths = [
    ...JSON.parse(process.env.PAC_DESIGN_PROMPT_IMAGES || "[]"),
    ...(args.includes("--pac-images") ? JSON.parse(args[args.indexOf("--pac-images") + 1]) : []),
  ];
  images = promptImages(paths, process.cwd(), { mediaProject, thumbnail });
  if (
    mediaProject &&
    !images.length &&
    paths.some((path) => typeof path === "string" && /\.(png|webp|jpe?g|gif)$/i.test(path))
  ) {
    prompt +=
      "\\nNo visual previews are attached. Do not claim to have inspected these images. Use their original project paths in the requested media tool.";
  }
}
const request =
  agent === "pac-router"
    ? op === "models" || checking
      ? { op: "text-models" }
      : { op: "text", prompt, model, images, mediaProject }
    : checkingPacli
      ? { agent, op: "models", details: true }
      : { agent, op, model, prompt, grantId, cwd: process.cwd() };
const line = JSON.stringify(request) + "\n";
if (line.length > 2000000) throw Error("Shorten the prompt or use smaller references.");
socket.write(line);
for await (const line of NodeReadline.createInterface({ input: socket })) {
  const { out, err, exit, models } = JSON.parse(line);
  if (checkingPacli && exit === 0) {
    const selected =
      model && model !== "default"
        ? models.find((item) => item.id === model)
        : (models.find((item) => item.default) ?? models[0]);
    if (!selected) throw Error("PACLI model unavailable");
    console.log("PACLI · " + selected.label);
    process.exit(0);
  }
  if (plain && out) {
    reply += out;
    if (reply.length > 2000000) throw Error("Design response too large");
  } else if (out) process.stdout.write(out);
  if (err) process.stderr.write(err);
  if (exit !== undefined) {
    process.exitCode = exit;
    socket.destroy();
    process.stdin.destroy();
    break;
  }
}

if (plain && process.exitCode === 0) {
  if (agent === "pac-router" && checking) {
    const models = reply.trim().split("\n").filter(Boolean);
    const selected = !model || model === "default" ? models[0] : model;
    if (!models.includes(selected)) throw Error("PAC Router model unavailable");
    console.log("PAC Router · " + selected);
    process.exit(0);
  }
  const calls = parseActions(
    reply,
    requestId,
    Boolean(process.env.PAC_DESIGN_IMAGE_MODEL),
    Boolean(process.env.PAC_DESIGN_VIDEO_MODEL),
  );
  if (!calls) process.stdout.write(reply);
  else
    for (const { tool, ...input } of calls) {
      const saved = await call(tool, input, showDraft);
      console.log(
        tool === "generate_image"
          ? "![Image](" + saved + ")"
          : tool === "generate_video"
            ? "[Video](" + saved + ")"
            : saved,
      );
    }
}
