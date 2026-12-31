import { updatePixels, lockPixels } from "./imagePanel.js";
import { chooseGroup, videoSettings, durationsFor, timeTitle } from "./videoPanel.js";
import { mediaQuote } from "./quotes.js";
import { activeMedia, modelName, summaryOf } from "./mediaModels.js";
import { imageCount, modelControls, setNativeOption } from "./modelControls.js";
import { outputLabel, outputPresets, aspectFor, qualities } from "./output.js";
import { $, api, button, dialog, esc, icon, isVideo, mediaURL, toast } from "./common.js";
import { photoTools } from "./photoTools.js";
import { imageTools } from "./imageTools.js";
import { tools, mediaChoices } from "./creative.js";
import {
  assetNode,
  captureVideoFrame,
  durationOf,
  releaseVideo,
  toBlob,
  upload,
  videoFrame,
} from "./render.js";
import { referenceCount } from "./kitData.js";
import { compose } from "./composer.js";

export function openMoreTools(anchor) {
  const menu = $("#menu");
  if (anchor.getAttribute("aria-expanded") === "true") return menu.hidePopover();
  menu.hidePopover();
  menu.classList.add("utilities-popup");
  const row = (action, id, label, glyph) => button(action, glyph, label, "", true, 'data-id="' + id + '"');
  menu.innerHTML =
    imageTools.map(([id, label, glyph]) => row("source-tool", id, label, glyph)).join("") +
    "<hr>" +
    tools
      .slice(5)
      .map(([id, label, glyph]) => row("quick", id, label, glyph))
      .join("");
  menu.onclick = (e) => {
    if (e.target.closest("button")) menu.hidePopover();
  };
  const rows = Array.from(menu.querySelectorAll("button"));
  menu.onkeydown = (e) => {
    if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
    e.preventDefault();
    rows[
      (rows.indexOf(document.activeElement) + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length
    ].focus();
  };
  menu.onbeforetoggle = (event) => {
    if (event.newState === "closed") {
      menu.classList.remove("utilities-popup");
      anchor.setAttribute("aria-expanded", "false");
      menu.onbeforetoggle = null;
    }
  };
  anchor.setAttribute("aria-expanded", "true");
  menu.showPopover();
  const r = anchor.getBoundingClientRect();
  menu.style.left = Math.max(8, r.right - menu.offsetWidth) + "px";
  menu.style.top = Math.max(8, Math.min(innerHeight - menu.offsetHeight - 8, r.bottom + 4)) + "px";
  if (anchor.matches(":focus-visible")) rows[0].focus();
}

// A tool is only attached to a project once the user picks a valid source.
async function sourcePicker(label, video, apply) {
  const modal = dialog(
    label,
    '<div class="tool-sources"><label class="tool-drop">' +
      icon("Upload", 24) +
      "<strong>点击上传或拖拽" +
      (video ? "视频" : "图片") +
      "到这里</strong><small>" +
      (video ? "MP4、MOV、WebM · 最大 96 MB" : "PNG、JPG、WebP 或 GIF") +
      '</small><input type="file" aria-label="上传' +
      (video ? "视频" : "图片") +
      '" accept="' +
      (video ? "video/mp4,video/webm,video/quicktime,.mov" : "image/png,image/jpeg,image/webp,image/gif") +
      '"></label>' +
      '<div class="tool-assets"></div></div>',
  );
  const box = $(".tool-sources", modal),
    drop = $(".tool-drop", box);
  let busy = false;
  const pick = async (file, id) => {
    if (busy || !modal.open || !box.isConnected) return;
    busy = true;
    try {
      if (file && !(video ? /^video\/(webm|mp4|quicktime)$/ : /^image\/(png|jpeg|webp|gif)$/).test(file.type))
        throw Error("请选择支持的文件类型。");
      const asset = id || (await upload(file));
      if (!modal.open || !box.isConnected) return;
      await apply(asset, file?.name, () => modal.open && box.isConnected);
    } catch (e) {
      toast(e.message);
    } finally {
      busy = false;
    }
  };
  $("input", drop).onchange = (e) => {
    if (e.target.files[0]) pick(e.target.files[0]);
  };
  drop.ondragover = (e) => e.preventDefault();
  drop.ondrop = (e) => {
    e.stopPropagation();
    e.preventDefault();
    if (e.dataTransfer.files.length) pick(e.dataTransfer.files[0]);
  };
  const { assets } = await api("api/assets");
  if (!box.isConnected) return;
  const choices = assets.filter((a) => isVideo(a.id) === video);
  const target = $(".tool-assets", box);
  if (choices.length)
    target.innerHTML =
      '<h3>我的素材</h3><div class="asset-grid">' +
      choices
        .map(
          ({ id }, i) =>
            '<button data-asset="' +
            esc(id) +
            '" aria-label="使用素材 ' +
            (i + 1) +
            '">' +
            (video
              ? '<video muted playsinline preload="metadata" src="' + mediaURL(id) + '"></video>'
              : '<img loading="lazy" src="' + mediaURL(id) + '" alt="">') +
            "</button>",
        )
        .join("") +
      "</div>";
  target.onclick = (e) => {
    const b = e.target.closest("button");
    if (b) pick(null, b.dataset.asset);
  };
}

export function chooseToolSource(state, id) {
  const label = photoTools[id]?.[0] ?? imageTools.find(([key]) => key === id)?.[1] ?? "精准编辑";
  return sourcePicker(label, false, async (asset, name, active) => {
    const node = await assetNode(asset, name || "参考图");
    if (!active()) return;
    await state.actions.newProject({ title: label, nodes: [node] });
    state.canvas.select([node.id], true);
    await state.actions.run(id);
  });
}

export async function extendVideo(state, direct, mode = "video-extend") {
  const before = state.doc;
  const edit = mode === "video-to-video";
  const title = edit ? "视频编辑" : "延长视频";
  const lastFrame = async (asset, active) => {
    const video = await videoFrame(mediaURL(asset));
    try {
      const length = await durationOf(video);
      const canvas = await captureVideoFrame(video, Math.max(0, length - 0.001), 2048);
      if (!active() || state.doc !== before) return;
      const frame = await upload(await toBlob(canvas));
      if (!active() || state.doc !== before) return;
      $("#modal").close();
      direct(
        {
          kind: "video",
          refs: [frame],
          prompt: "从原片最后一帧自然延续镜头，保持人物、环境、光线和运动方向一致。",
        },
        !!before,
      );
      toast("已将尾帧设为首帧。生成下一段视频前，请确认动作和时长。");
    } finally {
      releaseVideo(video);
    }
  };
  const choose = async (asset, _name, active) => {
    if (!active() || before !== state.doc) return;
    const intent = state.draft.kind === "video" ? state.draft : { kind: "video" };
    const selected = activeMedia(intent, state.caps)?.model;
    const rows = state.caps?.videoModels?.filter((m) => m.modes.includes(mode)) ?? [];
    if (!rows.length) {
      if (edit) return toast("请先启用支持原视频编辑的模型。");
      return lastFrame(asset, active);
    }
    rows.sort((a, b) => Number(b.model === selected) - Number(a.model === selected));
    const dialogEl = dialog(
      title,
      '<div class="source-video-models"><video playsinline muted controls preload="metadata" src="' +
        mediaURL(asset) +
        '"></video>' +
        "<p>" +
        (edit ? "选择模型，描述要修改的内容。" : "选择支持原片续写的模型，或提取尾帧作为新视频的起点。") +
        "</p>" +
        rows
          .map(
            (m, i) =>
              '<button data-clip-model="' +
              i +
              '">' +
              icon(edit ? "Clapperboard" : "Film", 18) +
              "<span>" +
              esc(modelName(m.model)) +
              (m.model === selected ? " · 当前" : "") +
              "<small>" +
              esc(m.extendSeconds && !edit ? "原片续写 · " + m.extendSeconds + " 秒 · 720p" : summaryOf(m)) +
              "</small></span>" +
              icon("ChevronRight", 14) +
              "</button>",
          )
          .join("") +
        (edit
          ? ""
          : '<hr><button data-clip-model="frame">' +
            icon("ImagePlay", 18) +
            "<span>尾帧续拍<small>只上传最后一帧，使用图生视频</small></span>" +
            icon("ChevronRight", 14) +
            "</button>") +
        "</div>",
    );
    const list = $(".source-video-models", dialogEl);
    const valid = () => list.isConnected && dialogEl.open && state.doc === before;
    list.onclick = async (e) => {
      const button = e.target.closest("button[data-clip-model]");
      if (!button || !valid()) return;
      const index = button.dataset.clipModel;
      if (index === "frame") {
        button.disabled = true;
        try {
          await lastFrame(asset, valid);
        } catch (error) {
          toast(error.message);
        } finally {
          button.disabled = false;
        }
        return;
      }
      const m = rows[Number(index)];
      if (!m) return;
      dialogEl.close();
      direct(
        {
          kind: "video",
          refs: [asset],
          mediaMode: mode,
          mediaModel: m.model,
          ...(m.extendSeconds && !edit && { duration: String(m.extendSeconds), resolution: "720p" }),
          prompt: edit ? "保持原片的镜头运动和构图，" : "沿用原片的运镜、光线和主体，自然延续画面。",
        },
        !!before,
      );
    };
  };
  const selected = state.canvas?.picked().find((n) => n.kind === "video");
  return selected ? choose(selected.asset, null, () => true) : sourcePicker(title, true, choose);
}

export { shareProject } from "./publish.js";

export function generatorSettings(state, anchor) {
  const d = state.draft,
    video = d.kind === "video";
  const currentOptions = () => mediaChoices(d.kind, state.caps, d.tool, referenceCount(state.doc, d), d);
  let opts = currentOptions();
  const extended = Array.isArray(video ? state.caps?.videoModels : state.caps?.image?.models);
  const popup = $("#preferences");
  const choices = (key, label, items, format = (x) => x) => {
    if (!items.length) return "";
    return (
      "<h3>" +
      label +
      '</h3><div class="generation-choices">' +
      items
        .map((v) => {
          const [w, h] = key === "ratio" && v ? String(v).split(":").map(Number) : [];
          const shape =
            w && h
              ? '<i style="width:' +
                (16 * w) / Math.max(w, h) +
                "px;height:" +
                (16 * h) / Math.max(w, h) +
                'px"></i>'
              : "";
          return (
            '<button data-option="' +
            key +
            '" data-value="' +
            esc(v) +
            '" aria-pressed="' +
            (String(v) === String(d[key])) +
            '">' +
            shape +
            esc(v ? format(v) : "自动") +
            "</button>"
          );
        })
        .join("") +
      "</div>"
    );
  };
  const output = { w: 0, h: 0, quality: "自动", ...d.output };
  let locked = false;
  const fixed = !!d.patch;
  const imageOptions = () => {
    const quality =
      '<h3 title="保存到画布的图片编码质量。模型原生分辨率由 ACO 决定。">质量 ' +
      icon("Info", 13) +
      '</h3><div class="generation-choices">' +
      qualities
        .map(
          (q) =>
            '<button data-output-quality="' +
            q +
            '" aria-pressed="' +
            (output.quality === q) +
            '">' +
            q +
            "</button>",
        )
        .join("") +
      "</div>";
    const size =
      '<h3 title="按目标尺寸居中裁切并缩放，模型原图的比例可能不同。">尺寸 ' +
      icon("Info", 13) +
      "</h3>" +
      '<div class="generation-size">' +
      ["w", "h"]
        .map(
          (k) =>
            "<label>" +
            k.toUpperCase() +
            '<input type="number" aria-label="' +
            (k === "w" ? "输出宽度" : "输出高度") +
            '" min="64" max="4096" step="1" placeholder="自动" data-dimension="' +
            k +
            '" value="' +
            (output[k] || "") +
            '"></label>',
        )
        .join(
          '<button data-lock-ratio aria-label="锁定宽高比" title="锁定宽高比" aria-pressed="false">' +
            icon("Link2", 14) +
            "</button>",
        ) +
      "</div>";
    const grid =
      '<h3>宽高比</h3><div class="generation-choices">' +
      outputPresets
        .map(([label, w, h], i) => {
          const shape =
            w && h
              ? '<i style="width:' +
                (16 * w) / Math.max(w, h) +
                "px;height:" +
                (16 * h) / Math.max(w, h) +
                'px"></i>'
              : "";
          const ratio = w ? label.split("(")[0] : "";
          return (
            '<button data-output-preset="' +
            i +
            '" data-option="ratio" data-value="' +
            ratio +
            '" aria-pressed="' +
            (output.w === w && output.h === h && (!d.ratio || w > 0)) +
            '">' +
            shape +
            label +
            "</button>"
          );
        })
        .join("") +
      "</div>";
    return extended
      ? '<details class="local-output" ' +
          (output.w || output.quality !== "自动" ? "open" : "") +
          "><summary>画布输出尺寸和压缩质量</summary><p>只调整放入画布的副本，保留模型原图。</p>" +
          quality +
          size +
          grid +
          "</details>"
      : quality + size + grid;
  };
  const position = () => {
    const rect = anchor.getBoundingClientRect();
    popup.style.left = Math.max(8, Math.min(innerWidth - popup.offsetWidth - 8, rect.left)) + "px";
    popup.style.top = Math.max(8, rect.top - popup.offsetHeight - 8) + "px";
  };
  const finish = () => {
    if (!video && !fixed && d.mediaMode !== "upscale") {
      d.output = { ...output };
      if (output.w && !d.size && !d.ratio) d.ratio = aspectFor(output.w, output.h, opts.ratios);
    }
    popup.hidePopover();
    compose(state, true);
  };
  function draw() {
    const expanded = $(".local-output", popup)?.open;
    opts = currentOptions();
    const videoPanel = video && extended && opts.model;
    popup.innerHTML =
      '<div class="generation-settings' +
      (videoPanel ? " video-panel" : "") +
      '"><header><strong>' +
      (video ? "视频设置" : "图像设置") +
      "</strong>" +
      button("close-options", "X", "关闭") +
      "</header>" +
      (videoPanel
        ? videoSettings(d, opts, modelControls(state, opts))
        : modelControls(state, opts) +
          (!video && !fixed && !extended
            ? imageOptions()
            : opts.ratios.length && !(extended && opts.model?.qualities)
              ? choices("ratio", video ? "宽高比" : "模型宽高比", ["", ...opts.ratios], (x) =>
                  x === "adaptive" ? "自适应" : x,
                )
              : "") +
          (opts.resolutions.length
            ? choices("resolution", video ? "分辨率" : "模型分辨率", ["", ...opts.resolutions])
            : "") +
          (opts.durations.length && !(extended && (opts.auto || opts.durations.length > 8))
            ? choices("duration", "时长", ["", ...opts.durations], (x) => x + " 秒")
            : "") +
          (!video && !fixed && extended && d.mediaMode !== "upscale" ? imageOptions() : "") +
          (!video && extended ? imageCount(d) : "")) +
      (video && !opts.allowed && !opts.model
        ? "<p>时长和分辨率取决于 ACO 中已启用的视频模型。</p>" +
          button("open-media", "Settings2", "模型偏好", "", true)
        : "") +
      (fixed ? "<p>局部修改沿用选区的尺寸。</p>" : "") +
      "</div>";
    if (!popup.matches(":popover-open")) popup.showPopover();
    const details = $(".local-output", popup);
    if (details) {
      if (expanded !== undefined) details.open = expanded;
      details.ontoggle = () => {
        if (details.isConnected && popup.matches(":popover-open")) position();
      };
    }
    position();
  }
  function recompose() {
    compose(state);
    anchor = $("#compose [data-act=generation-options]") || anchor;
  }
  function refresh(selector) {
    const scroll = popup.scrollTop;
    recompose();
    draw();
    popup.scrollTop = scroll;
    if (selector) $(selector, popup)?.focus({ preventScroll: true });
  }
  popup.oninput = (e) => {
    if (e.target.hasAttribute("data-native-pixel")) {
      if (updatePixels(popup, e, d, opts.model)) {
        const cost = $(".native-rate small", popup);
        if (cost)
          cost.textContent = mediaQuote(d, state.caps, referenceCount(state.doc, d))?.label || "按使用量计费";
        recompose();
      }
      return;
    }
    if (e.target.hasAttribute("data-video-time")) {
      const value = durationsFor(opts)[e.target.valueAsNumber];
      if (!value) return;
      d.duration = value;
      e.target.setAttribute("aria-valuetext", timeTitle(value));
      $("output[for=video-time]", popup).value = timeTitle(value);
      const price = $(".native-rate small", popup);
      if (price)
        price.textContent = mediaQuote(d, state.caps, referenceCount(state.doc, d))?.label || "按使用量计费";
      recompose();
      return;
    }
    if (e.target.dataset.native === "negativePrompt") {
      d.negativePrompt = e.target.value;
      state.generators?.update();
      return;
    }
    const key = e.target.dataset.dimension;
    if (!key) return;
    const other = key === "w" ? "h" : "w";
    const otherEl = $('[data-dimension="' + other + '"]', popup);
    const old = output[key] || 1024;
    const value = e.target.valueAsNumber;
    if (!Number.isInteger(value) || value < 64 || value > 4096) return;
    if (locked || !output[other]) {
      output[other] = Math.max(64, Math.min(4096, Math.round((value * (output[other] || 1024)) / old)));
      otherEl.value = output[other];
    }
    output[key] = value;
    for (const item of popup.querySelectorAll("[data-output-preset]"))
      item.setAttribute("aria-pressed", "false");
  };
  popup.onkeydown = (e) => {
    if (e.key === "Enter" && e.target.hasAttribute("data-native-pixel")) {
      e.preventDefault();
      if (!$(".pixel-error", popup).textContent) finish();
      return;
    }
    if (e.key === "Enter" && e.target.dataset.dimension) {
      e.preventDefault();
      if (!e.target.value || !e.target.reportValidity()) return;
      finish();
    }
  };
  popup.onchange = (e) => {
    if (e.target.dataset.native) {
      if (e.target.dataset.native === "negativePrompt") return;
      if (!e.target.checkValidity()) {
        e.target.reportValidity();
        return;
      }
      setNativeOption(d, e.target.dataset.native, e.target.value, currentOptions().model);
      if (d.mediaMode === "upscale") Object.assign(output, { w: 0, h: 0, quality: "自动" });
      refresh('[data-native="' + e.target.dataset.native + '"]');
      return;
    }
    if (!e.target.dataset.dimension) return;
    if (!e.target.value || !e.target.checkValidity()) {
      e.target.value = output[e.target.dataset.dimension] || "";
      toast("宽度和高度需在 64 到 4096 像素之间。");
      return;
    }
    d.output = { ...output };
    d.ratio = aspectFor(output.w, output.h, opts.ratios);
    anchor.querySelector("span").textContent = outputLabel(d);
    state.generators?.update();
  };
  popup.onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    e.stopPropagation();
    if (b.hasAttribute("data-pixel-lock")) return lockPixels(popup, b);
    if (b.dataset.videoGroup) {
      const k = b.dataset.videoGroup;
      if (!chooseGroup(d, state.caps, k)) return toast("当前素材不适用于该模式，请先移除冲突的参考素材。");
      const next = currentOptions();
      if (!next.ratios.includes(d.ratio)) d.ratio = "";
      if (!next.resolutions.includes(d.resolution)) d.resolution = "";
      if (!durationsFor(next).includes(d.duration)) d.duration = "";
      return refresh('[data-video-group="' + k + '"]');
    }
    if (b.hasAttribute("data-video-audio")) {
      d.audio = b.getAttribute("aria-checked") !== "true";
      return refresh("[data-video-audio]");
    }
    if (b.dataset.native) {
      setNativeOption(d, b.dataset.native, b.dataset.value, currentOptions().model);
      if (["size", "quality"].includes(b.dataset.native))
        return refresh('[data-native="' + b.dataset.native + '"][aria-pressed=true]');
      return finish();
    }
    if (b.hasAttribute("data-lock-ratio")) {
      locked = !locked;
      b.setAttribute("aria-pressed", String(locked));
      b.innerHTML = icon(locked ? "Link2" : "Link2Off", 14);
      return;
    }
    if (b.dataset.act === "open-media") {
      popup.hidePopover();
      return state.actions.run("preferences", anchor);
    }
    if (b.dataset.outputQuality) {
      output.quality = b.dataset.outputQuality;
      d.output = { ...output };
      anchor.querySelector("span").textContent = outputLabel(d);
      for (const item of popup.querySelectorAll("[data-output-quality]"))
        item.setAttribute("aria-pressed", String(item === b));
      return;
    }
    if (b.dataset.outputPreset !== undefined) {
      const [, w, h] = outputPresets[Number(b.dataset.outputPreset)];
      output.w = w;
      output.h = h;
      if (!d.size) d.ratio = w ? aspectFor(w, h, opts.ratios) : "";
    } else if (b.dataset.option) d[b.dataset.option] = b.dataset.value;
    finish();
  };
  draw();
  window.addEventListener("resize", position);
  popup.addEventListener("beforetoggle", () => window.removeEventListener("resize", position), {
    once: true,
  });
}
