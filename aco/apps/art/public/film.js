import { $, $$, button, clamp, dialog, download, esc, icon, isVideo, mediaURL, toast } from "./common.js";
import { stamp, subtitles } from "./deliverables.js";
import {
  assetNode,
  captureVideoFrame,
  picture,
  toBlob,
  upload,
  videoFrame,
  seekVideo,
  durationOf,
  releaseVideo,
} from "./render.js";
import { drawMotion } from "./motion.js";

const range = (s) => stamp(s.start).slice(0, -2) + " – " + stamp(s.end).slice(0, -2);
export function shotCards(m, shots) {
  const key = 'data-id="' + m.id + '"';
  const clip = m.refs?.find(isVideo);
  return `<section class="shot-card"><strong>分镜时间轴</strong><small>${shots.length} 个镜头 · ${stamp(shots.at(-1).end)}</small>
    ${shots
      .map(
        (
          s,
          i,
        ) => `<div class="shot-line"><header><b>${String(i + 1).padStart(2, "0")}</b><time>${range(s)}</time></header>
      <p>${esc(s.description)}</p>${s.subtitle ? `<q>${esc(s.subtitle)}</q>` : ""}
      <div class="artifact-bar">${clip ? button("film-cut", "Scissors", "查看片段", "secondary", true, key + ' data-index="' + i + '"') : ""}
      ${button("film-one", "Clapperboard", "转视频草稿", "secondary", true, key + ' data-index="' + i + '"')}</div></div>`,
      )
      .join("")}
    <div class="artifact-bar">${button("film-play", "Play", "预览分镜", "secondary", true, key)}
    ${button("film-export", "Download", "分镜表", "secondary", true, key)}
    ${shots.some((s) => s.subtitle) ? button("film-srt", "Download", "字幕 SRT", "secondary", true, key) : ""}</div></section>`;
}

function recorder(stream) {
  try {
    if (!window.MediaRecorder) throw Error("当前浏览器无法导出视频，请使用支持录制的浏览器。");
    const mimeType = (
      stream.getAudioTracks().length
        ? [
            'video/mp4;codecs="avc1.42001f,mp4a.40.2"',
            "video/webm;codecs=vp8,opus",
            "video/webm",
            "video/mp4",
          ]
        : [
            "video/mp4;codecs=avc1.42001f",
            "video/webm;codecs=vp9",
            "video/webm;codecs=vp8",
            "video/webm",
            "video/mp4",
          ]
    ).find((t) => MediaRecorder.isTypeSupported(t));
    if (!mimeType) throw Error("浏览器没有可用的视频编码器。");
    const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 5500000 });
    const parts = [];
    const result = new Promise((resolve, reject) => {
      rec.ondataavailable = (e) => {
        if (e.data.size) parts.push(e.data);
      };
      rec.onerror = () => reject(Error("视频编码中断，请重试。"));
      rec.onstop = () => {
        for (const t of stream.getTracks()) t.stop();
        if (!parts.length) return reject(Error("未取得视频帧。"));
        resolve(new Blob(parts, { type: rec.mimeType.split(";")[0] }));
      };
    });
    rec.start(750);
    return {
      stop() {
        if (rec.state !== "inactive") rec.stop();
      },
      result,
    };
  } catch (err) {
    for (const track of stream.getTracks()) track.stop();
    throw err;
  }
}
function saveVideo(blob) {
  const url = URL.createObjectURL(blob);
  download(url, "PAC-Art." + (blob.type.includes("mp4") ? "mp4" : "webm"));
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
async function putVideo(state, blob, title, active, showCanvas) {
  if (!active()) return;
  const id = await upload(blob);
  if (!active()) return;
  const node = await assetNode(id, title);
  if (!active()) return;
  showCanvas();
  state.canvas.add([node]);
  toast("视频已放入画布，原素材已保留。");
}

async function previewFilm(state, m, parsed, showCanvas) {
  const { shots, motion } = parsed;
  const doc = state.doc;
  const design = motion ?? {
    title: doc.title,
    detail: "",
    ratio: "16:9",
    background: "#20252c",
    surface: "#f1f0e9",
    accent: "#eb7038",
  };
  const length = shots.at(-1).end;
  const frames = await Promise.all(
    (m.refs ?? []).filter((id) => !isVideo(id)).map((id) => picture(mediaURL(id))),
  );
  if (state.doc !== doc) return;
  const modal = dialog(
    motion ? "代码成片" : "分镜预演",
    `<canvas class="motion-screen"></canvas><div class="film-transport">${button("movie-play", "Play", "播放")}
      <time></time><input aria-label="播放位置" type="range" min="0" max="${length}" step=".01" value="0"><small>${stamp(length)}</small></div>
      <div class="shot-index">${shots.map((s, i) => `<button data-shot="${i}"><b>${i + 1}</b>${range(s)}</button>`).join("")}</div>
      <p class="movie-description"></p><small class="record-status" aria-live="polite">本地无声预演 · 可导出片长 60 秒以内的预览</small>`,
    button("movie-spec", "Download", "分镜配置", "secondary", true) +
      '<div class="spacer"></div>' +
      button("movie-export", "Download", "导出视频", "secondary", true) +
      button("movie-add", "Plus", "放入画布", "primary", true),
  );
  modal.dataset.panel = "film";
  const canvas = $("canvas", modal);
  const [a, b] = design.ratio.split(":").map(Number);
  canvas.width = a >= b ? (a === b ? 960 : 1280) : 720;
  canvas.height = b >= a ? (a === b ? 960 : 1280) : 720;
  const clock = $("time", modal);
  const scrub = $("input", modal);
  const play = $("[data-act=movie-play]", modal);
  const status = $(".record-status", modal);
  const exportBtn = $("[data-act=movie-export]", modal);
  const add = $("[data-act=movie-add]", modal);
  const busy = (value) => {
    for (const el of $$("button,input", modal)) if (el.dataset.act !== "close") el.disabled = value;
    if (length > 60) exportBtn.disabled = add.disabled = true;
  };
  let raf,
    rendering,
    position = 0,
    blob,
    pointer;
  if (m.job?.recipe === "particle-hero") {
    status.textContent = "在预览中移动指针可旋转粒子。导出时使用自动运镜。";
    canvas.onpointermove = (e) => {
      if (rendering) return;
      const rect = canvas.getBoundingClientRect();
      pointer = {
        x: (2 * (e.clientX - rect.left)) / rect.width - 1,
        y: (2 * (e.clientY - rect.top)) / rect.height - 1,
      };
      if (!raf) seek(position);
    };
    canvas.onpointerleave = () => {
      pointer = undefined;
      if (!raf && !rendering) seek(position);
    };
  }
  const active = () => canvas.isConnected && modal.open && doc === state.doc;
  function seek(seconds) {
    position = clamp(seconds, 0, length);
    const i = shots.findIndex((s) => s.end > position);
    const index = i === -1 ? shots.length - 1 : i;
    scrub.value = String(position);
    clock.textContent = stamp(position);
    drawMotion(canvas, design, shots, frames, m.job?.recipe, position, rendering ? undefined : pointer);
    for (const el of $$("[data-shot]", modal))
      el.setAttribute("aria-pressed", String(Number(el.dataset.shot) === index));
    $(".movie-description", modal).textContent = shots[index].description;
  }
  function stop() {
    cancelAnimationFrame(raf);
    raf = undefined;
    rendering?.stop();
    play.innerHTML = icon("Play");
  }
  function start() {
    if (position >= length) seek(0);
    const startAt = performance.now() - position * 1000;
    play.innerHTML = icon("Square");
    const run = (now) => {
      if (!active()) return stop();
      seek((now - startAt) / 1000);
      if (rendering)
        status.textContent = "正在渲染 " + Math.round((position / length) * 100) + "% · 请保持窗口可见";
      if (position >= length) return stop();
      raf = requestAnimationFrame(run);
    };
    raf = requestAnimationFrame(run);
  }
  async function produce(insert) {
    if (rendering) return;
    stop();
    busy(true);
    try {
      if (!blob) {
        pointer = undefined;
        seek(0);
        if (!canvas.captureStream) throw Error("浏览器不支持录制画布。");
        rendering = recorder(canvas.captureStream(30));
        start();
        blob = await rendering.result;
        if (!active()) return;
      }
      status.textContent = "已完成无声预览 · " + (blob.size / 1048576).toFixed(1) + " MB";
      if (insert) {
        await putVideo(state, blob, design.title + " · 代码成片", active, showCanvas);
        if (active()) modal.close();
      } else saveVideo(blob);
    } catch (err) {
      if (active()) status.textContent = err.message;
    } finally {
      stop();
      rendering = undefined;
      if (active()) busy(false);
    }
  }
  play.onclick = () => (raf ? stop() : start());
  scrub.oninput = () => {
    stop();
    seek(Number(scrub.value));
  };
  for (const btn of $$("[data-shot]", modal))
    btn.onclick = () => {
      stop();
      seek(shots[btn.dataset.shot].start);
    };
  exportBtn.onclick = () => produce(false);
  add.onclick = () => produce(true);
  $("[data-act=movie-spec]", modal).onclick = () => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify({ design, shots }, null, 2)], { type: "application/json" }),
    );
    download(url, "PAC-Art-shots.json");
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };
  modal.addEventListener("close", stop, { once: true });
  busy(false);
  seek(0);
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) start();
}

export async function filmAction(action, state, m, i, parsed, showCanvas, direct, fileFromText) {
  const shots = parsed.shots;
  if (action === "film-play") return previewFilm(state, m, parsed, showCanvas);
  if (action === "film-export")
    return fileFromText(
      shots.map((s, i) => i + 1 + ". " + range(s) + "\n" + s.description + "\n" + s.subtitle).join("\n\n"),
      "text/plain;charset=utf-8",
      "PAC-Art-shots.txt",
    );
  if (action === "film-srt") return fileFromText(subtitles(shots), "text/plain;charset=utf-8", "PAC-Art.srt");
  const s = shots[i];
  if (!s) return;
  if (action === "film-cut") return editClip(state, m.refs?.find(isVideo), s, showCanvas, direct);
  if (action === "film-one")
    return direct(
      {
        kind: "video",
        prompt: s.description + (s.subtitle ? "\n字幕：" + s.subtitle : ""),
        refs: (m.refs ?? []).filter((id) => !isVideo(id)).slice(0, 1),
        duration: Math.round(s.end - s.start),
        ratio: parsed.motion?.ratio || "16:9",
      },
      true,
    );
}

function makeFrame(video, max = 2160) {
  const scale = Math.min(max / Math.max(video.videoWidth, video.videoHeight), 1);
  const c = document.createElement("canvas");
  c.width = Math.max(2, Math.round((video.videoWidth * scale) / 2) * 2);
  c.height = Math.max(2, Math.round((video.videoHeight * scale) / 2) * 2);
  c.getContext("2d").drawImage(video, 0, 0, c.width, c.height);
  return c;
}

async function filmstrip(asset, bar, length) {
  const v = await videoFrame(mediaURL(asset));
  try {
    const ctx = bar.getContext("2d");
    for (let i = 0; i < 12 && bar.closest("dialog[open]"); i++) {
      await seekVideo(v, (i * length) / 12);
      if (!bar.closest("dialog[open]")) break;
      const scale = Math.max(120 / v.videoWidth, 80 / v.videoHeight);
      const w = 120 / scale,
        h = 80 / scale;
      ctx.drawImage(v, (v.videoWidth - w) / 2, (v.videoHeight - h) / 2, w, h, i * 120, 0, 120, 80);
    }
  } finally {
    releaseVideo(v);
  }
}

export async function editClip(state, id, segment, showCanvas, direct, remake = false) {
  if (!isVideo(id)) return;
  const doc = state.doc;
  const video = await videoFrame(mediaURL(id));
  let length;
  try {
    length = await durationOf(video);
  } catch (e) {
    releaseVideo(video);
    throw e;
  }
  if (state.doc !== doc) {
    releaseVideo(video);
    return;
  }
  const min = Math.min(0.1, length);
  let from = clamp(segment?.start ?? 0, 0, length - min);
  let to = clamp(segment?.end ?? length, from + min, length);
  const action = (name, glyph, label, show = true) => button("clip-" + name, glyph, label, "secondary", show);
  const modal = dialog(
    remake ? "片段重拍" : "视频剪辑",
    `
    <div class="clip-surface"></div>
    <div class="film-transport">
      ${action("prev", "ChevronLeft", "后退 1/30 秒", false)}${action("preview", "Play", "播放片段")}
      ${action("next", "ChevronRight", "前进 1/30 秒", false)}<time></time><small>/ ${stamp(length)}</small>
      <div class="spacer"></div>${action("snap", "Camera", "提取当前帧")}
    </div>
    <div class="clip-strip">
      <canvas width="1440" height="80"></canvas>
      <div class="clip-region"></div>
      <input type="range" aria-label="定位画面" min="0" max="${length}" step=".001" value="${from}">
    </div>
    <div class="cut-fields">
      <label>入点<input type="number" aria-label="入点秒数" step=".01" min="0" max="${length}"></label>
      ${action("from", "PanelLeft", "用当前帧作入点", false)}
      <label>出点<input type="number" aria-label="出点秒数" step=".01" min="0" max="${length}"></label>
      ${action("to", "PanelRight", "用当前帧作出点", false)}
      <small></small>
    </div><small class="record-status" aria-live="polite"></small>`,
    action("redo", "Clapperboard", "片段重拍") +
      '<div class="spacer"></div>' +
      action("save", "Download", "导出片段") +
      button("clip-copy", "Plus", "保存剪辑副本", "primary", true),
  );
  modal.dataset.panel = "film";
  const active = () => video.isConnected && modal.open && doc === state.doc;
  const controls = new Map($$("button[data-act]", modal).map((b) => [b.dataset.act, b]));
  const btn = (n) => controls.get("clip-" + n);
  const status = $(".record-status", modal);
  $(".clip-surface", modal).append(video);
  const strip = $(".clip-strip", modal);
  const slider = $("input", strip);
  const [a, b] = $$(".cut-fields input", modal);
  video.controls = true;
  let encoding,
    raf,
    playing = false,
    busy = false;
  function display() {
    const s = video.currentTime;
    $("time", modal).textContent = stamp(s);
    slider.value = String(s);
  }
  function pause() {
    playing = false;
    video.pause();
    cancelAnimationFrame(raf);
    encoding?.stop();
    btn("preview").innerHTML = icon("Play") + "播放片段";
  }
  function scrub(sec) {
    if (busy) return;
    pause();
    video.currentTime = clamp(sec, 0, length);
    display();
  }
  function refresh() {
    a.value = String(+from.toFixed(3));
    b.value = String(+to.toFixed(3));
    const region = $(".clip-region", modal);
    region.style.left = (from / length) * 100 + "%";
    region.style.width = ((to - from) / length) * 100 + "%";
    $(".cut-fields small", modal).textContent = "已选 " + stamp(to - from);
    btn("copy").disabled = btn("save").disabled = to - from > 60;
    status.textContent =
      (remake
        ? "重拍只将首尾帧送入视频草稿，生成前可修改。"
        : to - from > 60
          ? "请选择 60 秒以内的片段。"
          : "按原速录制选区，保留原片。") + (video.captureStream ? "" : " 此浏览器将导出无声视频。");
    display();
  }
  function setCut(start, value) {
    if (!Number.isFinite(value)) return refresh();
    if (start) from = clamp(value, 0, to - min);
    else to = clamp(value, from + min, length);
    scrub(start ? from : Math.max(from, to - 0.03));
    refresh();
  }
  function advance(ctx) {
    if (!active() || video.ended || video.currentTime >= to || video.paused) return pause();
    if (ctx) {
      ctx.drawImage(video, 0, 0, ctx.canvas.width, ctx.canvas.height);
      status.textContent =
        "正在录制 " + Math.round(((video.currentTime - from) / (to - from)) * 100) + "% · 请保持窗口可见";
    }
    display();
    raf = requestAnimationFrame(() => advance(ctx));
  }
  async function freeze(task) {
    if (busy) return;
    pause();
    busy = true;
    video.controls = false;
    for (const el of $$("button,input", modal)) if (el.dataset.act !== "close") el.disabled = true;
    let message;
    try {
      await task();
    } catch (e) {
      message = e.message;
    } finally {
      pause();
      encoding = undefined;
      busy = false;
      if (active()) {
        video.controls = true;
        for (const el of $$("button,input", modal)) el.disabled = false;
        refresh();
        if (message) status.textContent = message;
      }
    }
  }
  async function capture(sec) {
    const blob = await toBlob(await captureVideoFrame(video, sec));
    if (!active()) throw Error("已取消");
    return upload(blob);
  }
  async function trim(insert) {
    if (to - from > 60) return;
    await seekVideo(video, from);
    if (!active()) return;
    video.playbackRate = 1;
    const surface = makeFrame(video, 1920);
    if (!surface.captureStream) throw Error("浏览器不支持录制。");
    const stream = surface.captureStream(30);
    let media;
    try {
      media = video.captureStream?.();
      const audio = media?.getAudioTracks() ?? [];
      for (const t of audio) stream.addTrack(t);
      encoding = recorder(stream);
      const result = encoding.result;
      const play = video.play().then(() => advance(surface.getContext("2d")));
      const [blob] = await Promise.all([result, play]);
      if (!active()) return;
      if (video.currentTime < to - 0.12) throw Error("未能完整录制所选片段，请保持窗口可见后再试。");
      if (insert) {
        await putVideo(state, blob, "视频剪辑 · " + range({ start: from, end: to }), active, showCanvas);
        if (active()) modal.close();
      } else saveVideo(blob);
    } finally {
      for (const t of [...stream.getTracks(), ...(media?.getTracks() ?? [])]) t.stop();
    }
  }
  btn("save").onclick = () => freeze(() => trim(false));
  btn("copy").onclick = () => freeze(() => trim(true));
  btn("redo").onclick = () =>
    freeze(async () => {
      const start = await capture(from);
      const end = await capture(Math.max(from, to - 0.04));
      if (!active()) return;
      modal.close();
      direct(
        {
          kind: "video",
          refs: start === end ? [start] : [start, end],
          prompt: segment?.description || "保留首尾构图和主体特征，重拍这一段。",
          duration: Math.max(1, Math.round(to - from)),
        },
        true,
      );
    });
  btn("snap").onclick = () =>
    freeze(async () => {
      const node = await assetNode(await capture(video.currentTime), "视频帧 · " + stamp(video.currentTime));
      if (active()) {
        showCanvas();
        state.canvas.add([node]);
        toast("已提取画面。");
      }
    });
  slider.oninput = () => scrub(Number(slider.value));
  btn("preview").onclick = async () => {
    if (playing) return pause();
    try {
      playing = true;
      await seekVideo(video, from);
      if (!active() || !playing) return;
      await video.play();
      btn("preview").innerHTML = icon("Square") + "暂停";
      advance();
    } catch (e) {
      pause();
      if (active()) status.textContent = e.message;
    }
  };
  btn("prev").onclick = () => scrub(video.currentTime - 1 / 30);
  btn("next").onclick = () => scrub(video.currentTime + 1 / 30);
  btn("from").onclick = () => setCut(true, video.currentTime);
  btn("to").onclick = () => setCut(false, video.currentTime);
  a.onchange = () => setCut(true, a.valueAsNumber);
  b.onchange = () => setCut(false, b.valueAsNumber);
  video.ontimeupdate = display;
  video.onended = () => {
    if (playing || encoding) pause();
  };
  modal.addEventListener(
    "close",
    () => {
      pause();
      video.ontimeupdate = video.onended = null;
      releaseVideo(video);
    },
    { once: true },
  );
  refresh();
  scrub(from);
  filmstrip(id, $("canvas", strip), length).catch(() => {
    if (active()) strip.classList.add("no-frames");
  });
}
