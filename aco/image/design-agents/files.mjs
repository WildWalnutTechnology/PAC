// Stdio MCP server executed only inside the Open Design container.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeURL from "node:url";

const root = process.cwd();
const schema = (properties, required) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const path = { type: "string", description: "Project-relative file name" };
const aspects = [
  "1:1",
  "16:9",
  "9:16",
  "4:3",
  "3:4",
  "3:2",
  "2:3",
  "21:9",
  "4:5",
  "5:4",
  "4:1",
  "1:4",
  "8:1",
  "1:8",
  "adaptive",
];
const tools = [
  ...["image", "video"].map((surface) => ({
    name: "generate_" + surface,
    description:
      "Generate a requested " +
      surface +
      " with the selected model and save it in the project. Use images for project reference images. Video requests may also use videos and audios from the project. Returns its actual relative path. Uses account credits.",
    inputSchema: schema(
      {
        path,
        prompt: { type: "string", minLength: 2, maxLength: 4000 },
        aspect: { type: "string", enum: aspects },
        images: { type: "array", items: path, maxItems: surface === "video" ? 50 : 16 },
        ...(surface === "video" && {
          length: { type: "integer", minimum: 2, maximum: 45 },
          videos: { type: "array", items: path, maxItems: 10 },
          audios: { type: "array", items: path, maxItems: 10 },
        }),
      },
      ["path", "prompt"],
    ),
  })),
  {
    name: "list_files",
    description: "List the contents of a design project directory.",
    inputSchema: schema({ path }, []),
  },
  {
    name: "read_file",
    description: "Read a UTF-8 project file.",
    inputSchema: schema({ path }, ["path"]),
  },
  {
    name: "write_file",
    description:
      "Create or replace a UTF-8 design project file, including HTML, CSS and JavaScript.",
    inputSchema: schema({ path, content: { type: "string" } }, ["path", "content"]),
  },
];

export function mediaGrant() {
  const grant = process.argv[2];
  if (!process.env.OD_TOOL_TOKEN && /^[a-f0-9-]{36}$/.test(grant))
    return JSON.parse(NodeFS.readFileSync("/tmp/pac-grant-" + grant, "utf8"));
  return {
    token: process.env.OD_TOOL_TOKEN,
    image: process.env.PAC_DESIGN_IMAGE_MODEL,
    video: process.env.PAC_DESIGN_VIDEO_MODEL,
    options: JSON.parse(process.env.PAC_DESIGN_MEDIA_OPTIONS || "{}"),
  };
}

const referenceFormats = {
  videos: { mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm" },
  audios: {
    mp3: "audio/mpeg",
    wav: "audio/wav",
    m4a: "audio/mp4",
    aac: "audio/aac",
    ogg: "audio/ogg",
    flac: "audio/flac",
  },
  images: {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
  },
};
function referenceType(path, kind) {
  if (
    typeof path !== "string" ||
    path.length >= 1024 ||
    path.includes("\0") ||
    NodePath.isAbsolute(path) ||
    path.split("/").includes("..")
  )
    return;
  const ext = NodePath.extname(path).slice(1).toLowerCase();
  const formats = referenceFormats[kind];
  return Object.hasOwn(formats, ext) ? formats[ext] : undefined;
}

function validReferences(list, kind, limit) {
  return (
    list === undefined ||
    (Array.isArray(list) && list.length <= limit && list.every((path) => referenceType(path, kind)))
  );
}

// Recheck the session's project directory in the daemon. A tool client may
// invoke its endpoint directly, without going through the MCP wrapper.
export function projectMedia(directory, list, kind) {
  if (!validReferences(list, kind, 10) || !["audios", "videos"].includes(kind))
    throw Error("Invalid video or audio references");
  return (list ?? []).map((path) => {
    const file = projectFile(path, directory);
    const stat = NodeFS.lstatSync(file);
    if (
      !stat.isFile() ||
      !stat.size ||
      stat.size > 100 * 1024 * 1024 ||
      NodeFS.realpathSync(file) !== file
    )
      throw Error("Invalid media reference");
    return { file, mime: referenceType(path, kind) };
  });
}

// A fresh user attachment is the only source of image content for text.
// Keep both the decoded data and the serialized control message bounded.
export function promptImages(paths, directory = root, { mediaProject = false, thumbnail } = {}) {
  const files = new Map();
  const limit = 1024 * 1024;
  for (const path of paths) {
    if (typeof path !== "string" || !/\.(png|webp|jpe?g|gif)$/i.test(path)) continue;
    const dir = path.startsWith("/tmp/od-uploads/") ? "/tmp/od-uploads" : directory;
    const name = NodePath.relative(dir, NodePath.resolve(directory, path));
    const mime = referenceType(name, "images");
    if (!mime) throw Error("Invalid PAC Router image path.");
    const file = projectFile(name, dir);
    if (files.has(file)) continue;
    const stat = NodeFS.lstatSync(file);
    if (NodeFS.realpathSync(file) !== file || !stat.isFile() || !stat.size)
      throw Error("Invalid PAC Router image attachment.");
    // A media turn may have many more source files than chat can see. Keep
    // all originals available to the media tools, never a partial visual set.
    if (mediaProject && (files.size >= 6 || stat.size > 20 * limit)) return [];
    if (files.size >= 6) throw Error("Use up to six images for PAC Router vision.");
    if (stat.size > 20 * limit) throw Error("Use images of at most 20 MiB for PAC Router vision.");
    files.set(file, { mime, size: stat.size });
  }
  const images = [];
  const total = [...files.values()].reduce((sum, { size }) => sum + size, 0);
  const budget = total > limit ? Math.floor(limit / files.size) : limit;
  for (const [file, { mime, size }] of files) {
    const data = NodeFS.readFileSync(file);
    if (data.length !== size) throw Error("PAC Router attachment changed. Please retry.");
    if (size <= budget) images.push("data:" + mime + ";base64," + data.toString("base64"));
    else {
      const jpeg = thumbnail?.(data, mime, budget);
      if (!jpeg?.length || jpeg.length > budget) {
        if (mediaProject) return [];
        throw Error("Could not prepare PAC Router vision previews. Use up to 1 MiB total.");
      }
      images.push("data:image/jpeg;base64," + jpeg.toString("base64"));
    }
  }
  return images;
}

function validMedia(args, video) {
  return (
    typeof args.prompt === "string" &&
    args.prompt.trim().length >= 2 &&
    args.prompt.length <= 4000 &&
    typeof args.path === "string" &&
    /^([a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(args.path) &&
    (video ? /\.mp4$/i : /\.(png|webp|jpe?g)$/i).test(args.path) &&
    (args.aspect === undefined || aspects.includes(args.aspect)) &&
    (args.length === undefined ||
      (video && Number.isInteger(args.length) && args.length >= 2 && args.length <= 45)) &&
    validReferences(args.images, "images", video ? 50 : 16) &&
    validReferences(args.videos, "videos", video ? 10 : 0) &&
    validReferences(args.audios, "audios", video ? 10 : 0)
  );
}

async function generate(args, video, onDraft) {
  if (
    !/^[/]app[/]\.od[/]projects[/][a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(root) ||
    !validMedia(args, video)
  )
    throw Error("Invalid project media request");
  for (const image of [...(args.images ?? []), ...(args.videos ?? []), ...(args.audios ?? [])]) {
    if (!NodeFS.statSync(projectFile(image)).isFile()) throw Error("Invalid reference");
  }
  const grant = mediaGrant();
  const surface = video ? "video" : "image";
  const { token } = grant;
  // Older MCP grants carry a single image model. They never authorize video.
  const model = grant[surface] ?? (video ? undefined : grant.model);
  if (!token || !model) throw Error("Media generation requires an authorized Open Design run");
  const signal = AbortSignal.timeout(video ? 1920000 : 455000);
  const post = async (url, body) => {
    const response = await fetch("http://127.0.0.1:7456/api/" + url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + token },
      redirect: "error",
      signal,
      body: JSON.stringify(body),
    });
    if (!response.ok) throw Error("Open Design media request failed (" + response.status + ")");
    return response.json();
  };
  const options = grant.options?.kind === surface ? grant.options : {};
  let task = await post("tools/media/generate", {
    pacMode: options.mode,
    pacDraft: options.draft,
    pacDraftId: options.draftId,
    pacVideos: args.videos,
    pacAudios: args.audios,
    pacAudio: options.audio,
    resolution: options.resolution,
    surface,
    image: args.images?.[0],
    images: args.images?.slice(1),
    length: video ? (options.length ?? args.length) : undefined,
    model,
    prompt: args.prompt,
    aspect: options.aspect ?? args.aspect,
    output: args.path,
  });
  while (task.status === "running" || task.status === "queued") {
    task = await post("media/tasks/" + encodeURIComponent(task.taskId) + "/wait", {
      since: task.nextSince ?? 0,
    });
  }
  if (task.status !== "done" || !task.file?.name) throw Error("Media generation failed");
  const draftId =
    options.draft && /^Seedance draft ([a-zA-Z0-9_-]{1,160})$/.exec(task.file.providerNote)?.[1];
  if (draftId) {
    if (!onDraft) return task.file.name + "\nSeedance draft ID " + draftId;
    onDraft(draftId);
  }
  return task.file.name;
}

function projectFile(path, directory = root) {
  const file = NodePath.resolve(directory, path);
  if (file !== directory && !file.startsWith(directory + "/")) throw Error("Outside project");
  let current = directory;
  for (const part of NodePath.relative(directory, file).split("/")) {
    current = NodePath.join(current, part);
    if (NodeFS.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error("Invalid path");
  }
  return file;
}

export async function call(name, args, onDraft) {
  const file = projectFile(args.path ?? ".");
  if (name === "generate_image" || name === "generate_video")
    return generate(args, name === "generate_video", onDraft);
  if (name === "list_files") return NodeFS.readdirSync(file).slice(0, 500).join("\n");
  if (name === "read_file") {
    const stat = NodeFS.statSync(file);
    if (!stat.isFile() || stat.size > 512 * 1024) throw Error("Invalid file");
    return NodeFS.readFileSync(file, "utf8");
  }
  if (
    name !== "write_file" ||
    typeof args.content !== "string" ||
    args.content.length > 1024 * 1024
  )
    throw Error("Invalid write");
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  const tmp = file + ".pac-" + crypto.randomUUID();
  NodeFS.writeFileSync(tmp, args.content, { flag: "wx" });
  NodeFS.renameSync(tmp, file);
  return "Saved " + args.path;
}

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url))
  for await (const line of NodeReadline.createInterface({ input: process.stdin })) {
    const { method, id, params } = JSON.parse(line);
    if (id === undefined) continue;
    let result;
    if (method === "initialize")
      result = {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "design", version: "1.0.0" },
      };
    else if (method === "tools/list") result = { tools };
    else if (method === "tools/call") {
      try {
        result = {
          content: [{ type: "text", text: await call(params.name, params.arguments ?? {}) }],
        };
      } catch {
        result = {
          isError: true,
          content: [
            {
              type: "text",
              text:
                params.name === "generate_image" || params.name === "generate_video"
                  ? "Media generation failed. Check the media task in Open Design."
                  : "Invalid or inaccessible project file. Use a relative path.",
            },
          ],
        };
      }
    } else if (method === "ping") result = {};
    else {
      console.log(
        JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Unknown method" } }),
      );
      continue;
    }
    console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }

// Validate the complete batch before performing any side effects. Never scan
// markdown or substrings for tool invocations.
export function parseActions(reply, requestId, allowImage, allowVideo = false) {
  if (!requestId || !reply.trimStart().startsWith("{")) return null;
  let batch;
  try {
    batch = JSON.parse(reply);
  } catch {
    return null;
  }
  if (
    batch.request !== requestId ||
    Object.keys(batch).length !== 2 ||
    !Array.isArray(batch.calls) ||
    !batch.calls.length ||
    batch.calls.length > 12
  )
    return null;
  const paths = new Set();
  let media = false;
  for (const action of batch.calls) {
    if (
      typeof action?.path !== "string" ||
      action.path.length > 512 ||
      !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$/.test(action.path) ||
      paths.has(action.path)
    )
      return null;
    paths.add(action.path);
    if (action.tool === "generate_image" || action.tool === "generate_video") {
      const video = action.tool === "generate_video";
      if (
        !(video ? allowVideo : allowImage) ||
        media ||
        !validMedia(action, video) ||
        Object.keys(action).some(
          (key) =>
            !["tool", "path", "prompt", "aspect", "images", "length", "videos", "audios"].includes(
              key,
            ),
        )
      )
        return null;
      media = true;
    } else if (
      action.tool !== "write_file" ||
      Object.keys(action).length !== 3 ||
      typeof action.content !== "string" ||
      action.content.length > 1024 * 1024
    )
      return null;
  }
  return batch.calls;
}
