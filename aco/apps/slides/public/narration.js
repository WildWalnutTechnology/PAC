import { ui } from "./i18n.js";
import { toBase64 } from "./binary.js";

// A native PCM WAV plays in PowerPoint, including browsers that record Opus or AAC.
async function wave(blob) {
  const context = new AudioContext();
  let decoded;
  try {
    decoded = await context.decodeAudioData(await blob.arrayBuffer());
  } finally {
    await context.close();
  }
  const rate = 24000;
  const length = Math.max(1, Math.ceil(decoded.duration * rate));
  if (length * 2 + 44 > 96 * 1024 * 1024) throw Error(ui("录音超过文稿的 96 MB 大小上限。"));
  const offline = new OfflineAudioContext(1, length, rate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  const samples = (await offline.startRendering()).getChannelData(0);
  const header = new DataView(new ArrayBuffer(44 + samples.length * 2));
  function ascii(offset, word) {
    for (let i = 0; i < word.length; i++) header.setUint8(offset + i, word.charCodeAt(i));
  }
  ascii(0, "RIFF");
  header.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, rate, true);
  header.setUint32(28, rate * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  ascii(36, "data");
  header.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    header.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  return new Blob([header.buffer], { type: "audio/wav" });
}

export function narrationDialog(client, modal, close, focus) {
  function make(tag, text) {
    const e = document.createElement(tag);
    if (text) e.textContent = text;
    return e;
  }
  function action(text) {
    const e = make("button", text);
    e.type = "button";
    return e;
  }
  const root = make("div");
  root.className = "command-fields";
  const status = make("p", ui("准备录制"));
  status.setAttribute("role", "status");
  const tools = make("div");
  tools.className = "recording-controls";
  const record = action(ui("开始录音")),
    pause = action(ui("暂停")),
    stop = action(ui("停止"));
  pause.hidden = stop.hidden = true;
  tools.append(record, pause, stop);
  const audio = make("audio");
  audio.controls = true;
  audio.hidden = true;
  const option = make("label");
  option.className = "check-field";
  const auto = make("input");
  auto.type = "checkbox";
  auto.checked = true;
  option.append(auto, ui("放映本页时自动播放"));
  const insert = action(ui("插入本页"));
  insert.className = "primary field-submit";
  insert.disabled = true;
  root.append(status, tools, audio, option, insert);
  modal(ui("录制本页旁白"), root);
  const dialog = document.getElementById("dialog"),
    lifetime = new AbortController();
  let recorder,
    stream,
    output,
    url,
    clock,
    begin,
    elapsed = 0,
    revision = 0;
  const release = () => {
    stream?.getTracks().forEach((track) => track.stop());
    stream = undefined;
  };
  function dispose() {
    lifetime.abort();
    revision++;
    if (recorder?.state && recorder.state !== "inactive") recorder.stop();
    release();
    audio.pause();
    if (url) URL.revokeObjectURL(url);
    clearInterval(clock);
  }
  dialog.addEventListener("close", dispose, { once: true, signal: lifetime.signal });
  window.addEventListener("pagehide", dispose, { once: true, signal: lifetime.signal });
  function time() {
    const secs = Math.floor(
      (elapsed + (recorder?.state === "recording" ? performance.now() - begin : 0)) / 1000,
    );
    return Math.floor(secs / 60) + "∶" + String(secs % 60).padStart(2, "0");
  }
  const statusClock = () => {
    status.textContent = (recorder?.state === "paused" ? ui("已暂停") + "　" : ui("正在录音") + "　") + time();
  };
  record.onclick = async () => {
    record.disabled = true;
    if (!navigator.mediaDevices?.getUserMedia || !globalThis.MediaRecorder) {
      status.textContent = ui("此窗口无法使用麦克风。可在“常用命令 → 音频”中导入已有录音。");
      record.disabled = false;
      return;
    }
    const take = ++revision;
    try {
      status.textContent = ui("正在连接麦克风…");
      const tracks = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (take !== revision) {
        tracks.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = tracks;
      const chunks = [];
      const type = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"].find((t) =>
        MediaRecorder.isTypeSupported(t),
      );
      recorder = new MediaRecorder(stream, type ? { mimeType: type } : {});
      recorder.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      recorder.onerror = () => {
        if (take === revision) status.textContent = ui("录音中断。请检查麦克风后重新录制。");
        release();
      };
      recorder.onstop = async () => {
        release();
        clearInterval(clock);
        if (take !== revision) return;
        pause.hidden = stop.hidden = true;
        status.textContent = ui("正在准备试听…");
        try {
          const result = await wave(new Blob(chunks, { type: recorder.mimeType }));
          if (take !== revision) return;
          if (url) URL.revokeObjectURL(url);
          output = result;
          url = URL.createObjectURL(result);
          audio.src = url;
          audio.hidden = false;
          insert.disabled = false;
          status.textContent = ui("已录制　{0}", time());
        } catch (issue) {
          if (take === revision) status.textContent = issue.message || ui("无法读取录音。");
        } finally {
          if (take === revision) {
            record.textContent = ui("重新录音");
            record.disabled = false;
            record.hidden = false;
          }
        }
      };
      audio.pause();
      audio.hidden = true;
      insert.disabled = true;
      record.hidden = true;
      pause.hidden = stop.hidden = false;
      pause.textContent = ui("暂停");
      elapsed = 0;
      begin = performance.now();
      recorder.start(1000);
      statusClock();
      clock = setInterval(statusClock, 250);
    } catch (issue) {
      release();
      record.disabled = false;
      status.textContent =
        issue.name === "NotAllowedError"
          ? ui("麦克风权限未开启。请在本窗口允许使用麦克风，或导入已有录音。")
          : issue.message || ui("无法使用麦克风。");
    }
  };
  pause.onclick = () => {
    if (recorder?.state === "recording") {
      elapsed += performance.now() - begin;
      recorder.pause();
      pause.textContent = ui("继续");
    } else if (recorder?.state === "paused") {
      begin = performance.now();
      recorder.resume();
      pause.textContent = ui("暂停");
    }
    statusClock();
  };
  stop.onclick = () => {
    if (!recorder || recorder.state === "inactive") return;
    if (recorder.state === "recording") elapsed += performance.now() - begin;
    recorder.stop();
  };
  insert.onclick = async () => {
    if (!output) return;
    insert.disabled = record.disabled = true;
    try {
      const doc = await client.execute("document.inspect");
      const name = ui("第{0}页旁白.wav", (doc.selection.slide + 1));
      const added = await client.execute("insert.audio", {
        data: await toBase64(output),
        name,
        rect: [24, 24, 42, 42],
      });
      const ids = added?.id === undefined ? {} : { ids: [added.id] };
      await client.execute("media.options", { ...ids, autoplay: auto.checked, hide: auto.checked });
      close();
      focus();
    } catch (issue) {
      status.textContent = issue.message || ui("无法插入录音。");
      insert.disabled = record.disabled = false;
    }
  };
}
