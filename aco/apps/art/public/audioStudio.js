import { $, $$, api, dialog, download, icon, toast } from "./common.js";
import { describeEffect, effects, encodeWav, synthesizeEffect, wavePeaks } from "./audioEffects.js";
import { isAttachment } from "./kitData.js";

function slider(name, label, min = 0, max = 100, step = 1) {
  return `<label class="sound-setting">
    <span>${label}</span>
    <input type="range" name="${name}" aria-label="${label}" min="${min}" max="${max}" step="${step}">
    <output></output>
  </label>`;
}

function body() {
  return `<section class="audio-studio">
    <textarea name="description" rows="2" maxlength="300" autofocus aria-label="音效描述"
      placeholder="描述你想要的音效，例如「6 秒轻柔的海浪声」"></textarea>
    <div class="sound-presets" role="group" aria-label="音效类型">
      ${effects.map(({ id, title }) => `<button type="button" data-effect="${id}">${title}</button>`).join("")}
    </div>
    <small class="sound-hint" aria-live="polite"></small>
    <div class="sound-settings">
      ${slider("duration", "时长", 0.25, 30, 0.25)}
      ${slider("intensity", "强度")}
      ${slider("brightness", "明亮度")}
    </div>
    <div class="sound-result" hidden>
      <div class="sound-meta">
        <strong role="status"></strong>
        <button type="button" data-audio="download" title="下载 WAV" aria-label="下载 WAV">
          ${icon("Download", 15)} WAV
        </button>
      </div>
      <div class="sound-player">
        <button type="button" data-audio="play"></button>
        <div class="sound-wave">
          <svg aria-hidden="true" viewBox="0 0 360 48" preserveAspectRatio="none"><path/><path/></svg>
          <input type="range" name="position" aria-label="试听进度" min="0" step="0.01">
        </div>
        <span class="sound-time"></span>
      </div>
    </div>
  </section>`;
}

function wavePath(samples) {
  const peaks = wavePeaks(samples, 120);
  const scale = 22 / Math.max(0.01, ...peaks);
  return Array.from(peaks, (peak, i) => {
    const height = Math.max(0.2, Math.round(peak * scale));
    return `M${i * 3 + 1.5} ${24 - height}v${height * 2}`;
  }).join("");
}

export function openAudioStudio(state, addReference) {
  const doc = state.doc;
  const modal = dialog(
    "音频生成",
    body(),
    `
    <small class="sound-local">${icon("CloudOff", 14)}本机生成 · 拟音</small>
    <button type="button" class="primary" data-audio="generate"></button>
    <button type="button" class="primary" data-audio="save" hidden>${icon("Plus")}添加到参考</button>`,
  );
  modal.dataset.panel = "audio-studio";
  const root = $(".audio-studio", modal);
  const description = $("textarea", root);
  const result = $(".sound-result", root);
  const seek = $('[name="position"]', result);
  const play = $('[data-audio="play"]', result);
  const generate = $('[data-audio="generate"]', modal);
  const save = $('[data-audio="save"]', modal);
  const settings = $$(".sound-setting input", root);
  const controller = new AbortController();
  const { signal } = controller;
  let effect = effects[0],
    output,
    frame;

  function active() {
    return !signal.aborted && modal.open && root.isConnected && doc === state.doc;
  }
  function release() {
    cancelAnimationFrame(frame);
    if (!output) return;
    const { audio, url } = output;
    output = null;
    audio.onended = audio.onplaying = audio.onpause = null;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(url);
  }
  function dispose() {
    observer.disconnect();
    controller.abort();
    release();
  }
  // dialog() can replace the contents of an open modal without firing "close".
  const observer = new MutationObserver(() => {
    if (!active()) dispose();
  });
  observer.observe(modal, { childList: true, attributeFilter: ["open"] });
  window.addEventListener(
    "pagehide",
    () => {
      if (active()) modal.close();
      dispose();
    },
    { signal },
  );

  function readSettings() {
    return {
      id: effect.id,
      ...Object.fromEntries(settings.map((input) => [input.name, input.valueAsNumber])),
    };
  }
  function refresh() {
    for (const node of $$("[data-effect]", root))
      node.setAttribute("aria-pressed", String(node.dataset.effect === effect.id));
    for (const input of settings) {
      const label = input.value + (input.name === "duration" ? " 秒" : "%");
      input.nextElementSibling.value = label;
      input.setAttribute("aria-valuetext", label);
    }
    const text = description.value.trim();
    const parsed = describeEffect(text);
    $(".sound-hint", root).textContent =
      text && parsed.id !== effect.id
        ? `将按选中的「${effect.title}」生成，可手动切换音效。`
        : "按描述中的关键词匹配，也可直接选择音效。";
    const same =
      output && Object.entries(readSettings()).every(([key, value]) => output.options[key] === value);
    if (output) $(".sound-meta strong", result).textContent = (same ? "" : "上次生成 · ") + output.title;
    save.hidden = !same || typeof addReference !== "function";
    generate.className = save.hidden ? "primary" : "secondary";
    generate.innerHTML = same ? icon("RefreshCw") + "重新生成" : icon("AudioLines") + "生成音效";
  }
  function configure(options) {
    const next = effects.find(({ id }) => id === options.id);
    if (next && next !== effect) {
      effect = next;
      options.duration ??= effect.duration;
      options.brightness ??= effect.id === "white" ? 100 : 60;
    }
    for (const input of settings) {
      if (options[input.name] != null) input.value = options[input.name];
    }
    refresh();
  }
  for (const node of $$("[data-effect]", root)) node.onclick = () => configure({ id: node.dataset.effect });
  for (const input of settings) input.oninput = refresh;
  description.oninput = () => configure(describeEffect(description.value));
  description.onkeydown = (event) => {
    if (event.isComposing || event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    generate.click();
  };
  configure({ duration: effect.duration, brightness: 60, intensity: 60 });

  function timeline() {
    const { audio, options } = output;
    const time = audio.currentTime;
    const label = time.toFixed(2);
    seek.value = time;
    seek.setAttribute("aria-valuetext", label + " 秒");
    $(".sound-time", result).textContent = label + "s";
    seek.parentNode.style.setProperty("--played", (100 * time) / options.duration + "%");
  }
  function tick() {
    timeline();
    if (!output.audio.paused) frame = requestAnimationFrame(tick);
  }
  function playButton(playing) {
    play.innerHTML = icon(playing ? "Square" : "Play", 15);
    play.title = playing ? "停止" : "试听";
    play.setAttribute("aria-label", play.title);
  }
  function stop() {
    cancelAnimationFrame(frame);
    output.audio.pause();
    output.audio.currentTime = 0;
    playButton(false);
    timeline();
  }
  play.onclick = async () => {
    if (!active() || !output) return;
    const { audio } = output;
    if (!audio.paused) return stop();
    try {
      await audio.play();
    } catch (error) {
      if (active() && output?.audio === audio && error.name !== "AbortError")
        toast("无法试听，请下载 WAV 文件播放。");
    }
  };
  seek.oninput = () => {
    if (!output) return;
    output.audio.currentTime = seek.valueAsNumber;
    timeline();
  };

  generate.onclick = () => {
    if (!active() || save.disabled) return;
    try {
      const options = readSettings();
      const seed = crypto.getRandomValues(new Uint32Array(1))[0];
      const samples = synthesizeEffect({ ...options, seed });
      const blob = new Blob([encodeWav(samples)], { type: "audio/wav" });
      const path = wavePath(samples);
      const title = `${effect.title} · ${options.duration} 秒`;
      release();
      const audio = document.createElement("audio");
      output = { options, title, blob, audio, url: URL.createObjectURL(blob) };
      audio.preload = "metadata";
      audio.onplaying = () => {
        playButton(true);
        cancelAnimationFrame(frame);
        tick();
      };
      audio.onended = stop;
      audio.onpause = () => playButton(false);
      audio.src = output.url;
      for (const node of $$("path", $(".sound-wave", result))) node.setAttribute("d", path);
      seek.max = options.duration;
      playButton(false);
      timeline();
      result.hidden = false;
      refresh();
      result.scrollIntoView({ block: "nearest" });
    } catch (error) {
      toast(error.message || "无法生成音效，请重试。");
    }
  };
  $('[data-audio="download"]', result).onclick = () => {
    if (active() && output) download(output.url, output.title + ".wav");
  };
  function saving(busy) {
    for (const input of [generate, save, description, ...settings, ...$$("[data-effect]", root)])
      input.disabled = busy;
    save.innerHTML = busy ? "正在添加…" : icon("Plus") + "添加到参考";
  }
  save.onclick = async () => {
    if (!active() || !output || save.disabled || save.hidden) return;
    saving(true);
    try {
      if (!output.asset) {
        const file = await api("api/attachments", { method: "POST", binary: output.blob, signal });
        if (!active()) return;
        if (!isAttachment(file.id) || !file.id.endsWith(".wav")) throw Error("保存音频失败，请重试。");
        output.asset = file.id;
      }
      await addReference({
        source: "file",
        type: "audio",
        asset: output.asset,
        title: output.title + ".wav",
      });
      if (active()) {
        modal.close();
        toast("音效已添加到项目参考。");
      }
    } catch (error) {
      if (active()) toast(error.message || "添加失败，请重试。");
    } finally {
      if (active()) saving(false);
    }
  };
  return modal;
}
