import { $, api, button, dialog, esc, mediaURL, isVideo, isAudio, onPanelClose } from "./common.js";
import { activeMedia, mediaId, maskStyle, modelName, refDescription } from "./mediaModels.js";
import { asReference, picture, referenceBlob, videoFrame, durationOf, releaseVideo } from "./render.js";

// Do not offer cancellation after a generation has been handed to ACO. While
// staging, closing this window prevents the subsequent paid request.
function uploadProgress(d, model) {
  const controller = new AbortController();
  let done = false,
    modal,
    panel,
    completed = 0;
  let status = "检查参考素材";
  const update = (count, text) => {
    completed = count;
    status = text;
    if (!panel) return;
    $("progress", panel).value = count;
    $("output", panel).textContent = status + " · " + count + " / " + d.refs.length;
  };
  const timer = setTimeout(() => {
    if (done || $("#modal").open) return;
    modal = dialog(
      "准备参考素材",
      '<section class="reference-progress"><p>' +
        esc(modelName(mediaId(model))) +
        " · " +
        esc(refDescription(d.refs)) +
        '</p><progress value="0" max="' +
        d.refs.length +
        '" aria-label="参考素材上传进度"></progress>' +
        '<output aria-live="polite"></output><small>上传完成后开始生成。现在取消可保留原草稿。</small></section>',
      button("stop-upload", "", "取消上传", "secondary", true),
    );
    panel = $(".reference-progress", modal);
    const cancel = () => {
      if (!done) controller.abort();
    };
    onPanelClose(modal, panel, cancel);
    $('[data-act="stop-upload"]', modal).onclick = () => {
      cancel();
      modal.close();
    };
    update(completed, status);
  }, 350);
  return {
    signal: controller.signal,
    update,
    end() {
      done = true;
      clearTimeout(timer);
      if (panel?.isConnected && modal.open) modal.close();
    },
  };
}

export async function mediaInputs(d, caps, gateway) {
  const model = activeMedia(d, caps);
  const staged = d.refs.some((id) => isVideo(id) || isAudio(id)) || d.refs.length > 3;
  if (!staged) return Promise.all(d.refs.map(asReference));
  if (!mediaId(model) || !(d.kind === "image" ? caps.image?.models : caps.videoModels))
    throw Error("请在支持多素材参考的 ACO 中打开。");
  const progress = uploadProgress(d, model);
  try {
    return await stageReferences(d, caps, gateway, model, progress);
  } catch (error) {
    if (progress.signal.aborted) throw Error("已取消上传，本次未提交生成。");
    throw error;
  } finally {
    progress.end();
  }
}

async function stageReferences(d, caps, gateway, model, { signal, update }) {
  if (model.inputVideoCap) {
    let duration = 0;
    for (const asset of d.refs.filter(isVideo)) {
      signal.throwIfAborted();
      const video = await videoFrame(mediaURL(asset));
      try {
        duration += await durationOf(video);
      } finally {
        releaseVideo(video);
      }
    }
    if (duration > model.inputVideoCap + 0.01)
      throw Error("参考视频总时长超过 " + model.inputVideoCap + " 秒，请先剪辑。");
  }
  const result = [];
  for (const asset of d.refs) {
    signal.throwIfAborted();
    const label = isAudio(asset) ? "音频" : isVideo(asset) ? "视频" : "图片";
    update(result.length, "正在上传" + label);
    const body =
      isAudio(asset) || isVideo(asset)
        ? await (await api(mediaURL(asset), { raw: true, signal })).blob()
        : await referenceBlob(asset);
    signal.throwIfAborted();
    const receipt = await api(gateway + "/references", {
      method: "POST",
      body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(168000)]),
      headers: {
        "Content-Type": body.type,
        "x-art-kind": d.kind,
        "x-art-revision": caps.revision,
        "x-art-model": mediaId(model),
      },
    });
    if (!/^pac-input-[\w-]{1,80}$/.test(receipt.id)) throw Error("参考素材上传失败，尚未提交生成。");
    signal.throwIfAborted();
    result.push(receipt.id);
  }
  return result;
}

// Build the guide at the actual submitted size. Layer sizes, screen zoom, and
// model input downscaling are independent. No guide pixels enter the project JSON.
export async function patchGuide(d, caps, reference) {
  const model = activeMedia(d, caps),
    style = maskStyle(d, model);
  if (!style) return {};
  if (!reference?.startsWith("data:image/")) throw Error("请重新选择局部修改的原图。");
  const image = await picture(reference);
  const w = image.naturalWidth,
    h = image.naturalHeight;
  if (w * h > 32_000_000) throw Error("参考图尺寸太大，请先缩小。");
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  const patch = d.patch;
  const rect = [patch.x * w, patch.y * h, patch.w * w, patch.h * h].map(Math.round);
  if (style === "markup") {
    ctx.drawImage(image, 0, 0);
    ctx.strokeStyle = "#FF2A54";
    ctx.lineWidth = Math.max(3, Math.round(Math.min(w, h) / 120));
    ctx.strokeRect(...rect);
  } else {
    const alpha = !!model.qualities;
    ctx.fillStyle = alpha ? "white" : "black";
    ctx.fillRect(0, 0, w, h);
    if (alpha) ctx.globalCompositeOperation = "destination-out";
    ctx.fillStyle = "white";
    if (patch.shape) ctx.drawImage(await picture(mediaURL(patch.shape)), 0, 0, w, h);
    else ctx.fillRect(...rect);
  }
  const url = canvas.toDataURL(style === "markup" ? "image/webp" : "image/png", 0.93);
  if (!url.startsWith("data:image/") || url.length > 11_184_835) throw Error("选区文件太大，请先缩小图片。");
  return { [style]: url };
}
