// This host accepts typed design tasks only. Account credentials and status
// lookups stay here, including when an app requests a signed upload.
import * as NodeTimersPromises from "node:timers/promises";
import { account, routerFetch } from "./account.mjs";

import { designModels, mediaPayload } from "./media.mjs";

const types = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
  ["video/mp4", "mp4"],
  ["video/quicktime", "mov"],
  ["video/webm", "webm"],
  ["audio/wav", "wav"],
  ["audio/mpeg", "mp3"],
  ["audio/aac", "aac"],
  ["audio/ogg", "ogg"],
  ["audio/flac", "flac"],
  ["audio/mp4", "m4a"],
]);

function targetAccount() {
  const { base, token } = account();
  return { base: base + "/v1/", token };
}

async function request(target, send, signal, path, body) {
  const response = await send(target.base + path, {
    method: body ? "POST" : "GET",
    redirect: "error",
    signal,
    headers: { authorization: "Bearer " + target.token, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw Error("PAC Router HTTP " + response.status);
  return response.json();
}

function https(value, origin) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (origin && url.origin !== origin)
  )
    throw Error("Invalid PAC Router media URL");
  return url.href;
}

const assetOrigin = "https://assets.sunra.ai";
async function uploadTicket(mime, post) {
  const ext = types.get(mime);
  if (!ext) throw Error("Invalid media type");
  const ticket = await post("media/upload", { file_name: "reference." + ext, content_type: mime });
  return {
    upload: https(ticket.upload_url),
    reference: https(ticket.file_url, assetOrigin),
  };
}

// An already running 0.27.1.4 adapter sends one inline reference. Keep that
// protocol working on upgrade without exceeding the queue's 100 KiB JSON cap.
async function legacyReference(data, post, send, signal) {
  if (typeof data !== "string" || data.length > 1398128) throw Error("Invalid reference");
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(data);
  if (!match) throw Error("Invalid reference");
  const { upload, reference } = await uploadTicket(match[1], post);
  const reply = await send(upload, {
    method: "PUT",
    headers: { "content-type": match[1] },
    body: Buffer.from(match[2], "base64"),
    redirect: "error",
    signal,
  });
  if (!reply.ok) throw Error("Image upload failed");
  return reference;
}

export async function generateMedia(
  input,
  signal,
  target = targetAccount(),
  send = fetch,
  delay = 3000,
) {
  const video = input.op === "video";
  const post = (path, body) => request(target, send, signal, path, body);
  const refs = input.references ?? [];
  if (
    !Array.isArray(refs) ||
    refs.length > (video ? 50 : 16) ||
    (refs.length && input.reference !== undefined)
  )
    throw Error("Invalid references");
  const images = refs.map((url) => https(url, assetOrigin));
  const mediaURLs = (list = []) => {
    if (!Array.isArray(list) || list.length > (video ? 10 : 0))
      throw Error("Invalid media references");
    return list.map((url) => https(url, assetOrigin));
  };
  const videos = mediaURLs(input.videos);
  const audios = mediaURLs(input.audios);
  const catalog = designModels((await post("models")).data);
  if (input.reference !== undefined) {
    mediaPayload(input, catalog, [null], videos, audios);
    images.push(await legacyReference(input.reference, post, send, signal));
  }
  const body = mediaPayload(input, catalog, images, videos, audios);
  // Never resubmit on timeout. Creation may already have incurred a charge.
  let job = await post(video ? "videos/generations" : "images/generations", body);
  const { id } = job;
  while (id && job.status === "pending") {
    await NodeTimersPromises.setTimeout(delay, undefined, { signal });
    job = await post("media/status", { id });
  }
  if (job.status !== "completed" || !job.data?.[0]?.url) throw Error("Media generation failed");
  const draftId = job.draft_task_id;
  return {
    url: https(job.data[0].url),
    ...(body.draft &&
      typeof draftId === "string" &&
      /^[a-zA-Z0-9_-]{1,160}$/.test(draftId) && { draftId }),
  };
}

export async function routeDesign(input, signal, target = targetAccount(), send = routerFetch) {
  const call = (path, body) => request(target, send, signal, path, body);
  if (input.op === "media-models") return { catalog: designModels((await call("models")).data) };
  if (input.op === "upload") return uploadTicket(input.mime, call);
  if (input.op === "image" || input.op === "video")
    return generateMedia(input, signal, target, send);
  if (input.op !== "text" && input.op !== "text-models") throw Error("Invalid request");
  const { data } = await call("models");
  const models = data
    .filter(
      (row) =>
        row.kind === "chat" &&
        row.available !== false &&
        typeof row.id === "string" &&
        /^[a-zA-Z0-9._/-]{1,128}$/.test(row.id),
    )
    .map((row) => row.id);
  const preferred = models.indexOf("deepseek-v4.1-flash");
  if (preferred > 0) models.unshift(...models.splice(preferred, 1));
  const vision = data.filter(
    (row) =>
      row.kind === "chat" &&
      row.available !== false &&
      models.includes(row.id) &&
      (row.agent?.vision ?? row.vision) === true,
  );
  if (input.op === "text-models")
    return {
      out: models.join("\n"),
      ...(input.details && { vision: vision.map((row) => row.id) }),
    };
  const { prompt } = input;
  const images = input.images ?? [];
  if (
    !Array.isArray(images) ||
    images.length > 6 ||
    images.some(
      (src) =>
        typeof src !== "string" ||
        !/^data:image\/(?:png|jpeg|webp|gif);base64,[a-zA-Z0-9+/]+={0,2}$/.test(src),
    ) ||
    images.join("").length > 1398360
  )
    throw Error("Invalid text attachments");
  const automatic = !input.model || input.model === "default";
  let model = automatic ? models[0] : input.model;
  if (automatic && images.length && !vision.some((row) => row.id === model)) {
    const rate = (row) =>
      row.usdPerMillion ? row.usdPerMillion.input + row.usdPerMillion.output : Infinity;
    model = vision.sort((a, b) => rate(a) - rate(b))[0]?.id ?? model;
  }
  if (
    typeof prompt !== "string" ||
    !prompt.trim() ||
    Buffer.byteLength(prompt) > 1100000 ||
    !models.includes(model)
  )
    throw Error("Invalid text request or unavailable model");
  const see = images.length && vision.some((row) => row.id === model);
  // A media project can reference the supplied paths through generate_image
  // or generate_video even when its text planner does not have vision.
  if (images.length && !see && !input.mediaProject)
    throw Error("Choose a PAC Router model marked Vision for image attachments.");
  const content = see
    ? [
        { type: "text", text: prompt },
        ...images.map((url) => ({ type: "image_url", image_url: { url } })),
      ]
    : prompt;
  const reply = await call("chat/completions", {
    model,
    messages: [{ role: "user", content }],
    max_tokens: 16384,
    // Long project briefs use the agent input budget, without granting server tools.
    tools: [],
  });
  const out = reply.choices?.[0]?.message?.content;
  if (typeof out !== "string" || !out.trim() || reply.choices[0].finish_reason === "length")
    throw Error("Incomplete PAC Router reply");
  return { out };
}
