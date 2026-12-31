import { $, $$, api, button, dialog, icon, isAudio, mediaURL, onPanelClose } from "./common.js";
import { categoryOf, kitMedia } from "./kitData.js";
import { audioAccept } from "./assetTypes.js";
import { bounds, layerName, raster, upload } from "./render.js";
import { kindOfRef, modelName } from "./mediaModels.js";
import { mediaQuote } from "./quotes.js";
import { speakerModels, speakingVideo, speechDraft, speechTiming } from "./talkingData.js";

const field = (key, label, values = []) =>
  "<label>" +
  label +
  '<select aria-label="' +
  label +
  '" name="' +
  key +
  '">' +
  values.map((s) => "<option>" + s + "</option>").join("") +
  "</select></label>";

function layout() {
  return `<div class="talking">
    <section class="talk-subject">
      <div class="talk-photo">
        <img alt="口播参考画面" hidden>
        <button type="button" data-picture>${icon("ImagePlus", 26)}选择人物图片</button>
        <input type="file" accept="image/png,image/webp,image/jpeg,image/gif" hidden>
      </div>
      <div class="talk-flex"><select name="picture" aria-label="参考画面"></select>
        <button type="button" class="secondary" data-replace>${icon("Upload", 16)}上传图片</button>
      </div>
      <p>正脸、嘴部清晰的图片效果更好。双人对话请用两人同框的图片。</p>
    </section>
    <section class="talk-controls">
      <div class="talk-flex"><div class="switch" role="group" aria-label="声音来源">
        <button type="button" data-source="text">输入台词</button>
        <button type="button" data-source="file">上传音频</button>
      </div><div class="spacer"></div>
      <select name="cast" aria-label="说话人数"><option value="single">单人口播</option><option value="pair">双人对话</option></select></div>
      <div class="talk-script">
        <textarea name="script" maxlength="1700" aria-label="台词" placeholder="输入人物要说的话"></textarea>
        <textarea name="reply" maxlength="1700" aria-label="右侧人物台词" placeholder="右侧人物的回答" hidden></textarea>
        <div class="talk-flex">${field("voice", "语气", ["亲切", "平静", "活泼", "专业", "沉稳"])}
          <span class="spacer"></span><button type="button" class="secondary" data-speak>${icon("Volume2", 16)}<span>本机试听</span></button></div>
        <small data-preview-hint></small>
      </div>
      <div class="talk-recording" hidden>
        <input type="file" accept="${audioAccept}" hidden>
        <button type="button" class="talk-drop">${icon("AudioLines")}<span>选择或拖入录音</span></button>
        <select aria-label="角色录音" name="recording" hidden><option value="">选择角色套件中的录音</option></select>
        <audio controls preload="metadata" hidden></audio>
        <small>请使用有权使用的录音，最长时长取决于所选模型。文件上限 20 MB。</small>
      </div>
      <label class="talk-flex">口型幅度<input name="amount" aria-label="口型幅度" type="range" min="10" max="150" step="5" value="100"><output>100%</output></label>
      <div class="talk-row">${field("head", "头部动作", ["自然", "轻微", "静止", "活跃"])}${field("expression", "表情", ["温暖", "放松", "专注", "惊喜", "严肃"])}</div>
      <div class="talk-row talk-settings">${field("model", "视频模型")}${field("duration", "视频时长")}</div>
      <small>口型和表情会写入视频描述。模型可能改变音色或节奏，无法保证逐帧对齐。</small>
      <div class="talk-alert" role="alert"></div>
    </section>
  </div>`;
}

// The preview only uses an installed, local browser voice. No audio is recorded
// or sent to a speech service. Only stop playback initiated by this view.
function localReading(view) {
  const engine = window.speechSynthesis;
  const play = $("[data-speak]", view);
  const text = $("span", play);
  const hint = $("[data-preview-hint]", view);
  const available = () => (engine?.getVoices() ?? []).filter((v) => v.localService);
  let sample;
  function ready() {
    const enabled = !!available().length;
    play.hidden = !enabled;
    hint.textContent = enabled
      ? "试听仅供核对台词，成片声音由视频模型生成。"
      : "成片声音由视频模型生成。本机暂无可试听的语音。";
  }
  function stop() {
    if (!sample) return;
    sample = null;
    engine.cancel();
    text.textContent = "本机试听";
  }
  play.onclick = () => {
    if (sample) return stop();
    const content = $$("textarea", view)
      .filter((el) => !el.hidden)
      .map((el) => el.value.trim())
      .filter(Boolean)
      .join("。");
    if (!content) return $("textarea", view).focus();
    if (engine.speaking || engine.pending) {
      hint.textContent = "本机正在朗读，请稍后再试。";
      return;
    }
    const voices = available();
    const lang = /[\u3400-\u9fff]/.test(content) ? "zh" : "en";
    const voice = voices.find((v) => v.lang.startsWith(lang)) ?? voices[0];
    if (!voice) return ready();
    const utterance = new SpeechSynthesisUtterance(content);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    sample = utterance;
    text.textContent = "停止试听";
    utterance.onend = utterance.onerror = (event) => {
      if (sample !== utterance) return;
      sample = null;
      text.textContent = "本机试听";
      if (event.type === "error") hint.textContent = "这台设备无法试听当前语音。";
    };
    engine.speak(utterance);
  };
  ready();
  engine?.addEventListener("voiceschanged", ready);
  return {
    stop,
    dispose() {
      stop();
      engine?.removeEventListener("voiceschanged", ready);
    },
  };
}

export function openTalking(state, selectionAsset, fromCommand = false) {
  const { doc, draft, caps, canvas } = state;
  if (!doc || !canvas) throw Error("请先进入画布。");
  if (!speakerModels(caps, false).length && !speakerModels(caps, true).length)
    throw Error("当前 ACO 没有支持有声口播的视频模型，请检查连接设置。");
  if (state.sending || state.refImport?.draft === draft) throw Error("请等待当前提交或素材导入完成。");
  const page = doc.pageId;
  const picked = canvas.picked();
  const visible = canvas
    .visible()
    .filter((n) => n.kind === "image")
    .reverse();
  const selected = picked.length === 1 ? visible.find((n) => n.id === picked[0].id) : undefined;
  const source = fromCommand ? draft.refs.find((id) => kindOfRef(id) === "image") : undefined;
  const originalAudio =
    fromCommand && speakerModels(caps, true).length ? draft.refs.find(isAudio) : undefined;
  const modal = dialog(
    "口播视频",
    layout(),
    '<div class="talk-price" aria-live="polite"></div>' +
      button("talk-cancel", "", "取消", "secondary", true) +
      button("talk-prepare", "", "准备视频草稿", "primary", true),
  );
  modal.dataset.panel = "talking";
  const view = $(".talking", modal);
  const get = (key) => $('[name="' + key + '"]', view);
  const apply = $('[data-act="talk-prepare"]', modal);
  const price = $(".talk-price", modal);
  const error = $(".talk-alert", view);
  const player = $("audio", view);
  const photo = $("img", view);
  const imagePicker = $(".talk-photo input", view);
  const soundPicker = $(".talk-recording input", view);
  const read = localReading(view);
  const frame = get("picture"),
    model = get("model"),
    duration = get("duration");
  const options = (el, values, value) => {
    el.replaceChildren(...values.map(([id, title]) => new Option(title, id)));
    if (values.some(([id]) => id === value)) el.value = value;
    el.disabled = !values.length;
  };
  const recording = get("recording");
  const portraits = new Map(),
    voices = new Map();
  const images = [["", "选择参考图片"], ...visible.map((n) => [n.id, layerName(n)])];
  if (source) {
    images.unshift(["draft", "草稿参考图"]);
    portraits.set("draft", source);
  }
  if (originalAudio) {
    voices.set("draft", originalAudio);
    recording.add(new Option("当前草稿录音", "draft"));
    recording.value = "draft";
  }
  options(frame, images, selected?.id ?? (source ? "draft" : ""));
  let pictureFile,
    pictureURL,
    audioFile,
    audioURL,
    length = 0,
    photoReady = false,
    photoError = "",
    photoVersion = 0,
    waiting = false,
    saving = false;
  let recorded = !!originalAudio || !speakerModels(caps, false).length;
  let sceneModel = draft.kind === "video" ? draft.mediaModel : draft.mediaPins?.video;
  sceneModel ||= caps.selection?.video || caps.video?.model;
  const current = () =>
    view.isConnected && modal.open && state.doc === doc && state.draft === draft && doc.pageId === page;
  async function previewPhoto() {
    const version = ++photoVersion;
    const node = visible.find((n) => n.id === frame.value);
    const asset = portraits.get(frame.value) || node?.asset;
    let url = frame.value === "file" ? pictureURL : asset && mediaURL(asset);
    photo.hidden = true;
    photoReady = false;
    photoError = "";
    $("[data-picture]", view).hidden = !!url;
    photo.removeAttribute("src");
    if (!url) return;
    try {
      if (node && (node.crop || node.angle || node.flipX || node.flipY || (node.opacity ?? 1) !== 1)) {
        const area = bounds([node]);
        const surface = await raster([node], { area, scale: Math.min(1, 880 / Math.max(area.w, area.h)) });
        if (!current() || version !== photoVersion) return;
        url = surface.toDataURL();
      }
      photo.src = url;
      await photo.decode();
      if (!current() || version !== photoVersion) return;
      photoReady = true;
      photo.hidden = false;
    } catch {
      if (!current() || version !== photoVersion) return;
      photoError = "无法读取人物图片，请重新选择。";
      $("[data-picture]", view).hidden = false;
    }
    redraw();
  }
  function redraw() {
    const pair = get("cast").value === "pair";
    get("reply").hidden = !pair;
    get("script").placeholder = pair ? "左侧人物的台词" : "输入人物要说的话";
    $(".talk-script", view).hidden = recorded;
    $(".talk-recording", view).hidden = !recorded;
    for (const el of $$("[data-source]", view)) {
      const file = el.dataset.source === "file";
      el.classList.toggle("active", file === recorded);
      el.setAttribute("aria-pressed", String(file === recorded));
      el.disabled = !speakerModels(caps, file).length;
    }
    const models = speakerModels(caps, recorded);
    const selectedModel = models.find((m) => m.model === model.value);
    const note = recorded && !!recording.value;
    const timing =
      selectedModel && speechTiming(selectedModel, recorded, recorded ? length : 0, duration.value);
    const loadingSound = note && waiting;
    const seconds = loadingSound ? undefined : timing?.seconds;
    options(
      duration,
      loadingSound ? [] : (timing?.durations ?? []).map((s) => [String(s), s + " 秒"]),
      String(seconds),
    );
    let problem = photoError;
    if (!selectedModel) problem = "请切换声音来源或检查可用的视频模型。";
    else if (recorded && note && !waiting && !length) problem = "无法读取录音时长，请尝试 WAV 或 MP3。";
    else if (!seconds && !loadingSound) problem = "录音超过这个模型的可选时长，请切换模型或分段录制。";
    error.textContent = problem;
    price.textContent = loadingSound ? "正在读取录音时长…" : "";
    if (selectedModel && seconds) {
      const quote = mediaQuote(
        speechDraft(selectedModel, recorded ? ["image.png", "voice.wav"] : ["image.png"], seconds),
        caps,
      );
      price.textContent = quote ? quote.label + " · " + quote.specs : "";
    }
    apply.disabled =
      saving ||
      !!problem ||
      !photoReady ||
      !frame.value ||
      (recorded ? !note || waiting : !get("script").value.trim() || (pair && !get("reply").value.trim()));
  }
  function switchSource(file) {
    read.stop();
    player.pause();
    recorded = file;
    const list = speakerModels(caps, file);
    options(
      model,
      list.map((m) => [m.model, modelName(m.model)]),
      sceneModel,
    );
    redraw();
  }
  function setAudio(url, name) {
    player.hidden = false;
    player.src = url;
    $(".talk-drop span", view).textContent = name;
    length = 0;
    waiting = true;
    duration.value = "";
    player.onloadedmetadata = () => {
      if (!current() || player.getAttribute("src") !== url) return;
      length = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : 0;
      waiting = false;
      redraw();
    };
    player.onerror = () => {
      if (!current() || player.getAttribute("src") !== url) return;
      waiting = false;
      length = 0;
      redraw();
    };
    switchSource(true);
  }
  function selectRecording() {
    const id = recording.value;
    player.pause();
    if (id === "file") return setAudio(audioURL, audioFile.name);
    if (voices.has(id))
      return setAudio(mediaURL(voices.get(id)), id === "draft" ? "当前草稿录音" : "从本机替换录音");
    player.removeAttribute("src");
    player.hidden = true;
    length = 0;
    waiting = false;
    $(".talk-drop span", view).textContent = "选择或拖入录音";
    redraw();
  }
  recording.onchange = selectRecording;
  function addFile(select, file) {
    select.querySelector('option[value="file"]')?.remove();
    select.prepend(new Option(file.name, "file"));
    select.value = "file";
  }
  function pickFile(file, audio) {
    if (!file || !current() || saving) return;
    if (audio) {
      if (!speakerModels(caps, true).length) return (error.textContent = "当前没有可用的参考音频模型。");
      if (!isAudio(file.name) || file.size > 20 * 1024 * 1024 || !file.size)
        return (error.textContent = "请选择 20 MB 内的 MP3、WAV、M4A、OGG、AAC 或 FLAC。");
      if (audioURL) URL.revokeObjectURL(audioURL);
      audioFile = file;
      audioURL = URL.createObjectURL(file);
      addFile(recording, file);
      selectRecording();
    } else {
      if (!/^image\/(png|webp|jpeg|gif)$/.test(file.type) || file.size > 30 * 1024 * 1024 || !file.size)
        return (error.textContent = "请选择 30 MB 内的 PNG、JPEG、WebP 或 GIF。");
      if (pictureURL) URL.revokeObjectURL(pictureURL);
      pictureFile = file;
      pictureURL = URL.createObjectURL(file);
      addFile(frame, file);
      previewPhoto();
      redraw();
    }
  }
  onPanelClose(modal, view, () => {
    read.dispose();
    player.pause();
    player.removeAttribute("src");
    if (pictureURL) URL.revokeObjectURL(pictureURL);
    if (audioURL) URL.revokeObjectURL(audioURL);
  });
  $('[data-act="talk-cancel"]', modal).onclick = () => modal.close();
  for (const el of $$("[data-picture],[data-replace]", view)) el.onclick = () => imagePicker.click();
  for (const el of $$("[data-source]", view)) el.onclick = () => switchSource(el.dataset.source === "file");
  $(".talk-drop", view).onclick = () => soundPicker.click();
  imagePicker.onchange = () => {
    pickFile(imagePicker.files[0], false);
    imagePicker.value = "";
  };
  soundPicker.onchange = () => {
    pickFile(soundPicker.files[0], true);
    soundPicker.value = "";
  };
  view.ondragover = (e) => e.preventDefault();
  view.ondrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    for (const file of e.dataTransfer.files)
      pickFile(file, isAudio(file.name) || file.type.startsWith("audio/"));
  };
  get("amount").oninput = () => {
    $("output", view).textContent = get("amount").value + "%";
  };
  frame.onchange = () => {
    previewPhoto();
    redraw();
  };
  model.onchange = () => {
    sceneModel = model.value;
    duration.value = "";
    redraw();
  };
  duration.onchange = redraw;
  get("cast").onchange = () => {
    read.stop();
    redraw();
  };
  for (const el of $$("textarea", view))
    el.oninput = () => {
      read.stop();
      redraw();
    };
  if (fromCommand && draft.prompt.length <= 1700) get("script").value = draft.prompt.trim();
  previewPhoto();
  if (originalAudio) selectRecording();
  else switchSource(recorded);
  // Names can repeat between kits. Keep each entry tied to a visible option,
  // and never select a voice just because its character is on the canvas.
  api("api/library")
    .then(({ items }) => {
      if (!current() || saving) return;
      for (const item of items) {
        if (categoryOf(item) !== "character") continue;
        const pics = document.createElement("optgroup"),
          sounds = document.createElement("optgroup");
        pics.label = sounds.label = "角色 · " + item.title;
        for (const entry of kitMedia(item, true)) {
          const kind = kindOfRef(entry.asset);
          if (kind === "video") continue;
          const audio = kind === "audio";
          const map = audio ? voices : portraits;
          const key = "kit:" + map.size;
          map.set(key, entry.asset);
          (audio ? sounds : pics).append(new Option(item.title + " · " + entry.name, key));
        }
        if (pics.children.length) frame.append(pics);
        if (sounds.children.length) recording.append(sounds);
      }
      recording.hidden = !recording.querySelector("optgroup");
    })
    .catch(() => {
      if (current()) error.textContent = "暂时无法读取角色套件，仍可以从本机选择文件。";
    });
  apply.onclick = async () => {
    if (!current() || apply.disabled || saving) return;
    saving = true;
    apply.disabled = true;
    view.inert = true;
    player.pause();
    read.stop();
    try {
      const node = doc.nodes.find((n) => n.id === frame.value && n.kind === "image" && !n.hidden);
      const image =
        frame.value === "file"
          ? await upload(pictureFile)
          : portraits.get(frame.value) || (node && (await selectionAsset(canvas, [node])));
      if (!current()) return;
      if (!image) throw Error("画面已变更，请重新选择图片。");
      const refs = [image];
      if (recorded) {
        const audio =
          recording.value === "file"
            ? (await api("api/attachments", { method: "POST", binary: audioFile })).id
            : voices.get(recording.value);
        if (!current()) return;
        if (!isAudio(audio)) throw Error("录音格式不受支持。");
        refs.push(audio);
      }
      const next = speakingVideo(state.caps, model.value, refs, Number(duration.value), {
        duet: get("cast").value === "pair",
        script: get("script").value,
        reply: get("reply").value,
        voice: get("voice").value,
        expression: get("expression").value,
        head: get("head").value,
        intensity: get("amount").value,
      });
      if (!current()) return;
      modal.close();
      state.actions.direct(next, true);
    } catch (err) {
      if (current()) {
        saving = false;
        view.inert = false;
        redraw();
        error.textContent = err.message;
      }
    }
  };
}
