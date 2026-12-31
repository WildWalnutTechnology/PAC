import { $, api, button, dialog, esc, mediaURL, toast } from "./common.js";
import { mediaQuote } from "./quotes.js";
import {
  imageModes,
  videoModes,
  refDescription,
  backgroundNames,
  qualityNames,
  modelName,
} from "./mediaModels.js";
import { generationMode, reuseMedia } from "./generationData.js";
import { upload } from "./render.js";

function row(label, value) {
  if (value === undefined || value === null || value === "") return "";
  return "<dt>" + esc(label) + "</dt><dd>" + esc(value) + "</dd>";
}
const pixelSize = (w, h) => (w && h ? w + " × " + h : "");
const ext = (id) => id.split(".").at(-1).toUpperCase();
const yesNo = (value) => (value === undefined ? "" : value ? "开启" : "关闭");

export function generationDetails(state, message, direct, download, jobs) {
  const { doc, session } = state;
  const { job: j, original, result, agent, refs = [] } = message;
  const source = original || result,
    video = j.kind === "video";
  const model = j.mediaModel || agent,
    settings = j.settings ?? {},
    mode = generationMode(message);
  const elapsed = (j.endedAt - j.startedAt) / 1000;
  const recover =
    !video &&
    !original &&
    !j.settings &&
    j.id &&
    (j.patch || j.output?.w || (j.output?.quality && j.output.quality !== "自动"));
  const fileLabel = video ? "下载原片" : recover ? "下载画布图" : "下载原图";
  const box = dialog(
    "生成详情",
    '<section class="render-details">' +
      (video
        ? '<video playsinline controls preload="metadata" src="' + mediaURL(source) + '"></video>'
        : '<img src="' + mediaURL(source) + '" alt="生成图片">') +
      '<p class="render-prompt">' +
      esc(j.prompt || (video ? "仅使用参考素材" : "高清放大")) +
      "</p><dl>" +
      row("模型", j.mediaModel ? modelName(model) : model) +
      row("生成模式", mode === "masked-editing" ? "局部修改" : (video ? videoModes : imageModes)[mode]) +
      row("参考素材", refDescription(refs)) +
      "<dt>" +
      (recover ? "画布文件" : video ? "原片" : "原图") +
      "</dt><dd data-dimensions>" +
      esc(ext(source)) +
      "</dd>" +
      row(
        "画布副本",
        original ? [pixelSize(j.output?.w, j.output?.h), ext(result)].filter(Boolean).join(" · ") : "",
      ) +
      row(
        "当时的设置",
        j.quote?.specs ||
          [
            settings.resolution,
            settings.duration === "auto" ? "自动时长" : settings.duration && settings.duration + " 秒",
          ]
            .filter(Boolean)
            .join(" · "),
      ) +
      row("宽高比", j.ratio === "adaptive" ? "智能匹配" : j.ratio) +
      row("质量", qualityNames[settings.quality]) +
      row("背景", backgroundNames[settings.background]) +
      row("草稿", yesNo(settings.draft)) +
      row("基础镜头", settings.cameraMove) +
      row("多镜头", yesNo(settings.multiShots)) +
      row("视频水印", yesNo(settings.watermark)) +
      row("参考方式", { reference: "仅作参考", auto: "自动判断" }[settings.taskType]) +
      (message.lastFrame
        ? '<dt>模型尾帧</dt><dd class="render-last-frame"><img alt="模型尾帧" src="' +
          mediaURL(message.lastFrame) +
          '">' +
          button("download-frame", "Download", "下载尾帧") +
          button("use-frame", "ImagePlay", "用尾帧续拍", "", true) +
          "</dd>"
        : row("返回尾帧", yesNo(settings.returnLastFrame))) +
      row("思考程度", { minimal: "最低", medium: "中", high: "高" }[settings.thinkingLevel]) +
      row("智能构思", yesNo(settings.thinking)) +
      row("种子", settings.seed) +
      row("提示词扩写", yesNo(settings.promptExpansion)) +
      row("负面提示词", settings.negativePrompt) +
      row("当时报价", j.quote?.label) +
      row("实际用时", elapsed > 0 ? elapsed.toFixed(1) + " 秒" : "") +
      "</dl></section>",
    (j.canFinalize ? button("finish-draft", "ImageUpscale", "草稿转高清", "secondary", true) : "") +
      (recover ? button("recover-source", "RefreshCw", "找回模型原图", "secondary", true) : "") +
      (original ? button("canvas-file", "Download", "画布副本", "secondary", true) : "") +
      button("model-file", "Download", fileLabel, "secondary", true) +
      button("restore-parameters", "RotateCcw", "复用设置", "primary", true),
  );
  box.dataset.panel = "render-details";
  const pane = $(".render-details", box),
    media = $(video ? "video" : "img", pane);
  const valid = () => pane.isConnected && box.open && state.doc === doc && doc.messages.includes(message);
  const update = () => {
    const size = video
      ? pixelSize(media.videoWidth, media.videoHeight)
      : pixelSize(media.naturalWidth, media.naturalHeight);
    $("[data-dimensions]", pane).textContent = [
      size,
      ext(source),
      video && Number.isFinite(media.duration) ? media.duration.toFixed(1) + " 秒" : "",
    ]
      .filter(Boolean)
      .join(" · ");
  };
  media.addEventListener(video ? "loadedmetadata" : "load", update, { once: true });
  update();
  box.addEventListener(
    "close",
    () => {
      if (video) media.pause();
    },
    { once: true },
  );
  const name = (model || "PAC Art") + " - " + doc.title;
  $('[data-act="model-file"]', box).onclick = () => download(source, name);
  if (message.lastFrame) {
    $('[data-act="download-frame"]', box).onclick = () => download(message.lastFrame, name + " - 尾帧");
    $('[data-act="use-frame"]', box).onclick = () => {
      if (!valid()) return;
      box.close();
      direct(
        {
          kind: "video",
          refs: [message.lastFrame],
          mediaModel: model,
          frameInput: "frames",
          prompt: "从上一段视频的尾帧自然续拍，保持原有的镜头方向和光线。",
        },
        true,
      );
    };
  }
  if (original) $('[data-act="canvas-file"]', box).onclick = () => download(result, name + " - 画布");
  $('[data-act="restore-parameters"]', box).onclick = () => {
    if (!valid()) return;
    box.close();
    if (j.draftOf) return finalizeDialog(state, message, jobs);
    direct(reuseMedia(message, state.caps), true);
  };
  if (j.canFinalize)
    $('[data-act="finish-draft"]', box).onclick = () => {
      if (valid()) finalizeDialog(state, message, jobs);
    };
  if (recover)
    $('[data-act="recover-source"]', box).onclick = async (event) => {
      const trigger = event.currentTarget;
      trigger.disabled = true;
      try {
        const file = await api("~pac/art/" + encodeURIComponent(j.id) + "/image", {
          raw: true,
          signal: AbortSignal.timeout(120000),
        });
        const id = await upload(await file.blob());
        if (!valid()) return;
        message.original = id;
        session.mark();
        await session.flush();
        if (valid()) generationDetails(state, message, direct, download, jobs);
      } catch {
        toast("原图暂不可用或任务已过期。画布副本仍可下载。");
      } finally {
        trigger.disabled = false;
      }
    };
}

export function finalizeDialog(state, message, jobs) {
  const { doc, caps } = state;
  const original = message?.job?.draftOf
    ? doc.messages.find((row) => row.id === message.job.draftOf)
    : message;
  const j = original?.job;
  const model = caps?.videoModels?.find((m) => m.model === j?.mediaModel && m.draft);
  if (!model || !j?.canFinalize || !j.id || j.state !== "completed")
    return toast("未找到可用的高清草稿，请检查模型设置或原任务。");
  const draft = {
    kind: "video",
    prompt: j.prompt,
    mediaModel: model.model,
    mediaMode: "draft-to-video",
    draftJob: j.id,
    draftOf: original.id,
    refs: [],
    skipProjectBrand: true,
    draftDuration: j.settings.duration ?? (j.mediaMode === "video-to-video" ? "auto" : model.defaultDuration),
    draftHasVideo: original.refs?.some((id) => /\.(mp4|webm|mov)$/.test(id)),
    ...(j.settings.format && { format: j.settings.format }),
  };
  const choices = ["1080p", "4k"].filter((size) => model.resolutions.includes(size));
  const modal = dialog(
    "草稿转高清",
    '<section class="source-video-models"><video playsinline muted controls preload="metadata" src="' +
      mediaURL(original.result) +
      '"></video><p>沿用草稿的内容、时长、比例和参考素材。需在 ACO 原任务有效时提交。高清生成单独计费。</p>' +
      choices
        .map((resolution) => {
          const q = mediaQuote({ ...draft, resolution }, caps);
          if (!q) return "";
          return (
            '<button data-final-size="' +
            resolution +
            '"><span>' +
            esc(resolution === "4k" ? "4K" : "1080p") +
            "<small>" +
            esc(q.label) +
            "</small></span></button>"
          );
        })
        .join("") +
      "</section>",
  );
  const panel = $(".source-video-models", modal);
  panel.onclick = async (e) => {
    const resolution = e.target.closest("[data-final-size]")?.dataset.finalSize;
    if (!choices.includes(resolution) || !panel.isConnected || !modal.open) return;
    if (doc !== state.doc || caps !== state.caps) return toast("页面或模型已更改，请重新选择。");
    // Wait for this dialog's close event before the confirmation starts
    // listening on the same shared dialog. Otherwise it can cancel itself.
    await new Promise((resolve) => {
      modal.addEventListener("close", resolve, { once: true });
      modal.close();
    });
    if (doc !== state.doc || caps !== state.caps) return;
    try {
      await jobs.submit({ ...draft, resolution }, true);
    } catch (error) {
      toast(error.message);
    }
  };
}
