import {
  $,
  $$,
  clamp,
  button,
  dialog,
  download,
  esc,
  icon,
  mediaURL,
  onPanelClose,
  toast,
} from "./common.js";
import {
  assetNode,
  durationOf,
  bounds,
  raster,
  releaseVideo,
  seekVideo,
  upload,
  videoFrame,
  layerName,
} from "./render.js";
import { stamp } from "./deliverables.js";
import { borderSample } from "./photoPixels.js";
import { clipScales, clipSize } from "./videoPixels.js";
import { frameCanvas, clipRenderer, processClip } from "./videoProcess.js";

const dimensions = ({ width, height }) => width + " × " + height;
const colorHex = (rgb) => "#" + Array.from(rgb.slice(0, 3), (c) => c.toString(16).padStart(2, "0")).join("");
const slider = (key, name, value) => `<label class="clip-range"><span>${name}</span><output>${value}</output>
  <input aria-label="${name}" type="range" min="0" max="100" value="${value}" name="${key}"></label>`;
const segment = (name, values) =>
  '<div class="clip-segment" data-option="' +
  name +
  '">' +
  values
    .map(
      ([key, label], i) => '<button aria-pressed="' + !i + '" data-pick="' + key + '">' + label + "</button>",
    )
    .join("") +
  "</div>";
function cutoutOptions(photos) {
  return `<h3>识别主体</h3>
    ${segment("subject", [
      ["portrait", "人像"],
      ["color", "按颜色"],
    ])}
    <div data-show="portrait">${slider("threshold", "分割强度", 48)}</div>
    <div data-show="color" hidden>
      <div class="clip-color"><label>去除颜色 <input type="color" name="key" value="#00ff00"></label>
      <button data-pipette aria-pressed="false">${icon("Pipette", 15)} 在原片取色</button></div>
      ${slider("tolerance", "容差", 18)}
    </div>
    ${slider("feather", "边缘柔化", 18)}
    <h3>背景</h3>
    ${segment("background", [["transparent", "透明"], ["solid", "纯色"], ...(photos.length ? [["photo", "画布图片"]] : [])])}
    <label class="clip-color" data-show="solid" hidden>填充颜色 <input type="color" name="fill" value="#f5f4ed"></label>
    <select aria-label="选择背景图片" name="photo" data-show="photo" hidden>${photos.map((node, i) => '<option value="' + i + '">' + esc(layerName(node)) + "</option>").join("")}</select>`;
}
function enhanceOptions(scales, w, h) {
  return `<h3>输出尺寸</h3><select name="scale" aria-label="输出尺寸">${scales
    .map(
      (key) =>
        '<option value="' +
        key +
        '">' +
        (key === "1" ? "原尺寸" : key.length === 1 ? key + " 倍" : key) +
        " · " +
        dimensions(clipSize(w, h, key)) +
        "</option>",
    )
    .join("")}</select>
    ${slider("sharpness", "锐化强度", 50)}
    <p>先增强原片细节，再按比例放大。拖动分隔线，对比发丝、文字和轮廓。</p>`;
}
function screen(w, h, seconds, controls) {
  return `<section class="video-editor">
    <div class="clip-layout">
      <div class="clip-body">
        <div class="clip-screen">
          <div class="clip-pair">
            <canvas aria-label="处理后预览"></canvas><canvas aria-label="原片预览"></canvas>
            <span class="clip-before">原片</span><span class="clip-after">处理后</span>
            <i class="clip-split">${icon("ArrowLeftRight", 16)}</i>
            <input name="split" aria-label="原片对比" type="range" value="40" min="0" max="100">
          </div>
          <div class="clip-rendering" hidden><progress max="1" value="0"></progress><span></span></div>
        </div>
        <div class="clip-time">
          <time>00:00</time><input name="time" aria-label="视频预览时间" type="range" min="0" step=".01" value="0" max="${Math.max(0, seconds - 0.001)}"><time>${stamp(seconds).slice(0, -2)}</time>
        </div>
        <div class="clip-status" role="status"></div>
      </div>
      <div class="clip-controls">
        <div class="clip-metadata"><span>原片</span><strong>${w} × ${h}</strong></div>
        ${controls}
        <label class="clip-sound"><input type="checkbox" name="sound" checked> 保留原声</label>
        <p data-explain></p>
      </div>
    </div></section>`;
}

export async function editVideo(state, node, effect) {
  const doc = state.doc,
    page = doc.pageId,
    id = node.asset;
  const video = await videoFrame(mediaURL(id));
  const w = video.videoWidth,
    h = video.videoHeight;
  const scales = clipScales(w, h);
  let seconds;
  try {
    if (!scales.length) throw Error("视频尺寸超过本机处理范围，请先缩小原片。");
    seconds = await durationOf(video);
  } catch (err) {
    releaseVideo(video);
    throw err;
  }
  const valid = () =>
    state.doc === doc && doc.pageId === page && doc.nodes.includes(node) && node.asset === id;
  if (!valid()) {
    releaseVideo(video);
    return;
  }
  const photos = doc.nodes.filter((n) => n.kind === "image" && n.asset && !n.hidden);
  const cut = effect === "cutout";
  const title = cut ? "视频去背景" : "视频变清晰";
  const modal = dialog(
    title,
    screen(w, h, seconds, cut ? cutoutOptions(photos) : enhanceOptions(scales, w, h)),
    '<small class="clip-spec"></small>' +
      button("clip-return", "RotateCcw", "重新调整", "secondary", true, "hidden") +
      button("clip-save", "Download", "下载视频", "secondary", true, "hidden") +
      button("clip-stop", "", "取消处理", "secondary", true, "hidden") +
      button("clip-process", cut ? "ScanFace" : "ImageUpscale", "处理整段", "primary", true) +
      button("clip-place", "Plus", "添加到画布", "primary", true, "hidden"),
  );
  modal.dataset.panel = "video-editor";
  const panel = $(".video-editor", modal),
    field = (key) => $('[name="' + key + '"]', panel);
  const btn = (key) => $('[data-act="clip-' + key + '"]', modal);
  const box = $(".clip-screen", panel),
    pair = $(".clip-pair", panel);
  const [after, before] = $$("canvas", pair);
  const timeline = $(".clip-time", panel),
    info = $(".clip-status", panel),
    spec = $(".clip-spec", modal);
  const controls = $(".clip-controls", panel),
    progress = $(".clip-rendering", panel);
  const session = new AbortController();
  const active = () => !session.signal.aborted && modal.open && panel.isConnected && valid();
  let player,
    url,
    file,
    task,
    timer,
    serial = 0,
    drawing = false,
    ready = false,
    sampling = false,
    photo,
    backdropNode;
  const previewScale = Math.min(1, 1280 / Math.max(w, h));
  const pw = Math.max(1, Math.round(w * previewScale)),
    ph = Math.max(1, Math.round(h * previewScale));
  const renderer = clipRenderer(pw, ph, session.signal);
  const draw = before.getContext("2d", { willReadFrequently: true });
  const output = after.getContext("2d");
  before.width = after.width = pw;
  before.height = after.height = ph;
  pair.style.aspectRatio = w + "/" + h;
  pair.style.setProperty("--clip-aspect", String(w / h));
  const options = { effect, subject: "portrait", background: "transparent" };
  if (!cut) field("scale").value = scales.includes("2") ? "2" : "1";
  if (cut) {
    const probe = frameCanvas(48, 48).getContext("2d");
    probe.drawImage(video, 0, 0, 48, 48);
    const color = borderSample(probe.getImageData(0, 0, 48, 48).data, 48, 48);
    field("key").value = colorHex(color);
    if (color[1] > Math.max(color[0], color[2]) + 110) options.subject = "color";
  }
  function cleanFile() {
    if (player) {
      releaseVideo(player);
      player.remove();
      player = null;
    }
    if (url) {
      URL.revokeObjectURL(url);
      url = null;
    }
    file = null;
  }
  const cleanup = () => {
    if (session.signal.aborted) return;
    clearTimeout(timer);
    session.abort();
    task?.abort();
    releaseVideo(video);
    cleanFile();
    renderer.close();
  };
  onPanelClose(modal, panel, cleanup);
  function settings() {
    return {
      ...options,
      ...clipSize(w, h, cut ? "1" : field("scale").value),
      sound: field("sound").checked,
      ...(cut
        ? {
            key: field("key").value,
            fill: field("fill").value,
            photo,
            tolerance: Number(field("tolerance").value),
            threshold: Number(field("threshold").value),
            feather: Number(field("feather").value),
          }
        : { sharpness: Number(field("sharpness").value) }),
    };
  }
  function mode(key) {
    const processing = key === "processing",
      result = key === "result";
    panel.dataset.state = key;
    timeline.hidden = processing || result;
    controls.hidden = pair.hidden = result;
    progress.hidden = !processing;
    btn("process").hidden = processing || result;
    btn("process").disabled = !ready;
    btn("stop").hidden = !processing;
    btn("place").hidden = btn("save").hidden = btn("return").hidden = !result;
    for (const element of $$("button,input,select", controls)) element.disabled = processing;
  }

  function compare() {
    const value = sampling ? 100 : Number(field("split").value);
    pair.style.setProperty("--clip-split", value + "%");
    pair.classList.toggle("sampling", sampling);
    $(".clip-before", panel).hidden = value < 20;
    $(".clip-after", panel).hidden = value > 80;
    const pick = $("[data-pipette]", panel);
    if (pick) pick.setAttribute("aria-pressed", String(sampling));
  }
  function describe() {
    const config = settings();
    spec.textContent = dimensions(config) + " · " + seconds.toFixed(2) + " 秒";
    for (const row of $$(".clip-segment", controls)) {
      for (const b of $$("button", row))
        b.setAttribute("aria-pressed", String(b.dataset.pick === options[row.dataset.option]));
    }
    for (const row of $$("[data-show]", controls))
      row.hidden = ![options.subject, options.background].includes(row.dataset.show);
    for (const range of $$(".clip-range", controls)) $("output", range).textContent = $("input", range).value;
    $("[data-explain]", controls).textContent =
      cut && config.background === "transparent"
        ? "本机逐帧处理，导出带透明通道的 WebM。"
        : "本机逐帧处理，保留原片。优先导出 MP4。";
  }
  async function refresh(version) {
    if (!active() || drawing || version !== serial || file || task) return;
    drawing = true;
    try {
      const time = Number(field("time").value);
      $("time", timeline).textContent = stamp(time).slice(0, -2);
      await seekVideo(video, time);
      if (!active() || version !== serial) return;
      draw.clearRect(0, 0, pw, ph);
      draw.drawImage(video, 0, 0, pw, ph);
      if (options.background === "photo") {
        const n = photos[Number(field("photo").value)];
        if (n !== backdropNode) {
          const box = bounds([n]);
          const scale = Math.min(4096 / Math.max(box.w, box.h), Math.max(w / box.w, h / box.h));
          const img = await raster([n], { area: box, scale });
          if (!active() || version !== serial) return;
          photo = img;
          backdropNode = n;
        }
      } else photo = backdropNode = null;
      const config = settings();
      const found = await renderer.draw(before, { ...config, width: pw, height: ph });
      if (!active() || version !== serial) return;
      output.clearRect(0, 0, pw, ph);
      output.drawImage(renderer.output, 0, 0, pw, ph);
      ready = true;
      info.textContent = !found
        ? options.subject === "portrait"
          ? "当前帧未识别到人像。请拖动时间轴或改用「按颜色」。"
          : "当前帧的主体也被去除了，请降低容差。"
        : sampling
          ? "点击原片上的背景颜色。"
          : "拖动分隔线对比，拖动时间轴查看其他帧。";
    } catch (error) {
      if (active() && version === serial) info.textContent = error.message;
    } finally {
      drawing = false;
      if (active() && version !== serial) schedule(0);
      else if (active()) btn("process").disabled = !ready;
    }
  }
  function schedule(delay = 55) {
    clearTimeout(timer);
    const version = ++serial;
    ready = false;
    btn("process").disabled = true;
    info.textContent = "正在处理预览…";
    describe();
    timer = setTimeout(() => refresh(version), delay);
  }
  field("split").oninput = compare;
  field("time").oninput = () => schedule();
  controls.oninput = () => schedule();
  controls.onclick = (e) => {
    const b = e.target.closest("button");
    if (!b || task) return;
    if (b.hasAttribute("data-pipette")) {
      sampling = !sampling;
      compare();
      info.textContent = sampling ? "点击原片上的背景颜色。" : "拖动分隔线对比，拖动时间轴查看其他帧。";
    } else if (b.dataset.pick) {
      sampling = false;
      compare();
      options[b.parentElement.dataset.option] = b.dataset.pick;
      schedule(0);
    }
  };
  pair.onclick = (e) => {
    if (!sampling) return;
    const rect = before.getBoundingClientRect();
    const x = clamp(Math.floor(((e.clientX - rect.left) * pw) / rect.width), 0, pw - 1);
    const y = clamp(Math.floor(((e.clientY - rect.top) * ph) / rect.height), 0, ph - 1);
    field("key").value = colorHex(draw.getImageData(x, y, 1, 1).data);
    sampling = false;
    compare();
    schedule(0);
  };
  btn("stop").onclick = () => task?.abort();
  btn("process").onclick = async () => {
    if (task || !active() || !ready || file) return;
    sampling = false;
    compare();
    const job = (task = new AbortController());
    const params = settings();
    mode("processing");
    info.textContent = "正在读取视频…";
    $("progress", progress).value = 0;
    $("span", progress).textContent = "正在准备";
    try {
      const converted = await processClip(id, w, h, params, job.signal, (part, time, n) => {
        if (!active() || job.signal.aborted) return;
        const value = clamp(part, 0, 1);
        $("progress", progress).value = value;
        $("span", progress).textContent =
          value === 1 ? "正在写入视频…" : "正在处理 " + Math.floor(value * 100) + "%";
        info.textContent =
          "已处理 " + n + " 帧 · " + stamp(time || 0).slice(0, -2) + " / " + stamp(seconds).slice(0, -2);
      });
      if (!active() || job.signal.aborted) return;
      url = URL.createObjectURL(converted.blob);
      const movie = await videoFrame(url);
      if (!active() || job.signal.aborted) {
        releaseVideo(movie);
        return;
      }
      player = movie;
      player.controls = true;
      player.classList.toggle("alpha", converted.alpha);
      player.setAttribute("aria-label", "处理结果");
      box.append(player);
      file = converted.blob;
      mode("result");
      info.textContent = [
        file.type === "video/mp4" ? "MP4" : "WebM",
        converted.alpha ? "透明背景" : "",
        converted.audio ? "保留原声" : "无音轨",
        converted.frames + " 帧",
        (file.size / 1048576).toFixed(2) + " MB",
      ]
        .filter(Boolean)
        .join(" · ");
    } catch (error) {
      if (active() && !job.signal.aborted)
        info.textContent = error.message || "视频编码失败，请降低分辨率后重试。";
    } finally {
      task = null;
      if (active() && !file) {
        cleanFile();
        mode("editing");
        if (job.signal.aborted) info.textContent = "已取消处理，原片不变。";
      }
    }
  };
  btn("return").onclick = () => {
    if (task) return;
    cleanFile();
    mode("editing");
    schedule(0);
  };
  btn("save").onclick = () => {
    if (file && url)
      download(url, layerName(node) + " - " + title + (file.type === "video/mp4" ? ".mp4" : ".webm"));
  };
  btn("place").onclick = async () => {
    if (!active() || !file || task) return;
    const save = (task = new AbortController());
    btn("place").disabled = btn("return").disabled = true;
    try {
      const result = await upload(file);
      if (!active() || save.signal.aborted) return;
      const item = await assetNode(result, title);
      if (!active() || save.signal.aborted) return;
      state.canvas.add([item]);
      modal.close();
      toast("视频已添加到画布，原片已保留。");
    } catch (error) {
      if (active()) toast(error.message);
    } finally {
      if (active()) btn("place").disabled = btn("return").disabled = false;
      task = null;
    }
  };
  mode("editing");
  compare();
  schedule(0);
}
