import { referenceOrder } from "./referenceOrder.js";
import { agentPicker } from "./agentPicker.js";
import { cameraTrigger } from "./cameraMoves.js";
import { frameIndices, videoAttachments, videoLibrary, chooseGroup, videoSummary } from "./videoPanel.js";
import { pickModel, modelGlyph } from "./modelPicker.js";
import {
  acceptsReference,
  optionalPrompt,
  kindOfRef,
  videoMode,
  sizeNames,
  activeMedia,
  mediaId,
  mediaModels,
  canSwitchTo,
  modelKeywords,
  requestedModel,
  useModel,
  summaryOf,
  modelName,
  videoModes,
  qualityNames,
} from "./mediaModels.js";
import { authoringLabel } from "./authoring.js";
import { referenceCount, referenceCapacity } from "./kitData.js";
import { brandBadge, projectLogo } from "./projectBrand.js";
import { voiceButton } from "./dictation.js";
import { outputLabel } from "./output.js";
import { $, button, dialog, esc, icon, isVideo, thumb, menu, select, storage, toast } from "./common.js";
import { mediaChoices, toolNames } from "./creative.js";
import { mediaQuote } from "./quotes.js";
import { recipeFor } from "./recipes.js";

export const modes = {
  chat: ["Agent", "CircleUserRound", "请描述你的设计需求，“/”使用技能，“@”引用参考"],
  image: ["图片生成", "Image", "描述想生成的图片，包括主体、风格和画面细节…"],
  video: ["视频生成", "Video", "描述场景、动作和镜头运动，或添加首尾帧…"],
};
export const newDraft = () => ({
  kind: "chat",
  prompt: "",
  refs: [],
  ratio: "",
  tool: storage.get("image-tool", ""),
  resolution: "",
  duration: "",
  mode: storage.get("mode", "thinking"),
  instanceId: storage.get("instance", ""),
  model: storage.get("model", ""),
});
export function findAgent(caps, d) {
  const agents = caps?.agents ?? [];
  return agents.find((a) => a.instanceId === d.instanceId) || agents.find((a) => a.preferred) || agents[0];
}
export function configure(state) {
  const { caps, draft: d } = state;
  const agent = findAgent(caps, d);
  if (agent) {
    if (agent.instanceId !== d.instanceId || !agent.models.includes(d.model)) d.model = agent.defaultModel;
    d.instanceId = agent.instanceId;
  }
  if (caps && d.tool && !routes(caps).includes(d.tool)) d.tool = "";
}
export function sourceLabel(state) {
  const { caps, draft: d } = state;
  if (d.kind === "chat") return findAgent(caps, d)?.name ?? (state.loading ? "连接中" : "选择 Agent");
  const current = activeMedia(d, caps);
  if (requestedModel(d, caps) && !current) return "重新选择模型";
  if (d.kind === "video") return current?.model || "视频模型";
  if (
    requestedModel(d, caps) ||
    d.refs.length ||
    projectLogo(state.doc, d) ||
    d.tool === "router" ||
    (caps?.image.order.length === 1 && caps.image.order[0] === "router")
  )
    return current?.id ?? "参考图模型";
  return toolNames[d.tool] ?? "跟随 ACO";
}
function parameters(state) {
  const { draft: d, caps } = state;
  if (d.kind === "chat") return "";
  const opts = mediaChoices(d.kind, caps, d.tool, referenceCount(state.doc, d), d);
  const group = (key, values, placeholder, fmt = (x) => x) => {
    if (!values.length) return "";
    const items = values.map((x) => [String(x), fmt(x)]);
    if (!items.some(([value]) => value === d[key])) d[key] = "";
    return select(key, [["", placeholder], ...items], d[key], placeholder);
  };
  const refs =
    d.kind !== "video" || !d.refs.length
      ? ""
      : '<span class="ref-mode">' + (videoModes[opts.mode] || "参考素材") + "</span>";
  const quote = mediaQuote(d, caps, referenceCount(state.doc, d));
  const warning =
    !state.loading && !opts.allowed
      ? button("settings", "CircleAlert", "检查设置", "alert-link", true)
      : opts.allowed
        ? '<small class="cost" aria-live="polite">' + esc(quote?.label ?? "生成会使用账户额度") + "</small>"
        : "";
  return (
    '<div class="parameters">' +
    refs +
    group("ratio", opts.ratios, "比例", (v) => (v === "adaptive" ? "智能匹配" : v)) +
    group("resolution", opts.resolutions, "尺寸") +
    group("duration", opts.auto ? ["auto", ...opts.durations] : opts.durations, "时长", (n) =>
      n === "auto" ? "自动时长" : n + " 秒",
    ) +
    warning +
    "</div>"
  );
}

export function resizeInput(el) {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = Math.min(180, el.scrollHeight) + "px";
  const submit = $('[data-act="send"]');
  if (submit) {
    const empty = !el.value.trim() && el.dataset.marked !== "true" && el.dataset.optional !== "true";
    submit.disabled = empty || submit.dataset.busy === "true";
    const voice = $("[data-act=voice]", el.closest(".composer"));
    if (voice) {
      submit.hidden = voice.getAttribute("aria-pressed") === "true" || empty;
      voice.hidden = !submit.hidden;
    }
  }
}

export function compose(state, focus = false) {
  state.stopVoice?.();
  const el = $("#compose");
  if (!el) return;
  const { draft: d } = state;
  const importing = state.refImport?.draft === d;
  const sending = state.sending || importing;
  const old = $("textarea", el);
  const selected = recipeFor(d.skill?.id);
  const switching = state.doc?.messages.findLast(
    (m) =>
      (m.conversation ?? "default") === state.chatId && m.job?.kind === "chat" && m.job.state === "pending",
  );
  const home = !state.doc;
  const dock = state.doc && state.panel === "dock";
  const example =
    d.kind !== "chat" || d.refs.length || d.authoring
      ? ""
      : selected
        ? selected.id === "skill-creator"
          ? "我想把每次都要做的工作变成一个技能，具体是"
          : selected.id === "identity"
            ? "为一家海边面包店设计 Logo 系统，海军蓝与黄油白。"
            : "为我制作" + selected.title + "，" + selected.labels[0] + "是"
        : !state.doc
          ? "创建一个温馨的咖啡厅风格菜单海报"
          : "";
  el.dataset.kind = d.kind;
  const active = old && document.activeElement === old;
  const start = old?.selectionStart,
    end = old?.selectionEnd;
  const [label, glyph, hint = modes[d.kind][2]] = dock ? modes[d.kind] : authoringLabel(d);
  const chat = d.kind === "chat";
  const source = sourceLabel(state);
  const displayModel = !chat && mediaId(activeMedia(d, state.caps)) === source ? modelName(source) : source;
  const extended = !chat && (d.kind === "image" ? state.caps?.image?.models : state.caps?.videoModels);
  const compact = !!extended && !!state.doc && !dock;
  const model = !chat && activeMedia(d, state.caps);
  const refMode = d.kind === "video" && videoMode(d, model);
  const optional = optionalPrompt(d, state.caps);
  const summary =
    d.kind === "image" && extended && !d.output?.w
      ? [
          d.mediaMode === "upscale"
            ? "放大 " + (d.resolution || "2K")
            : qualityNames[d.quality] ||
              (model?.qualities ? "低" : "") ||
              d.resolution ||
              model?.defaultResolution ||
              "自动",
          d.size && d.size !== "auto"
            ? sizeNames[d.size] || d.size.replace("x", "×")
            : d.ratio || (!d.size && model?.qualities ? "1:1" : "自动"),
          (d.count || 1) + " 张",
        ].join(" · ")
      : d.kind === "video" && extended
        ? videoSummary(d, model)
        : outputLabel(d);
  el.classList.toggle("media-compact", compact);
  const quote = (dock || compact) && !chat ? mediaQuote(d, state.caps, referenceCount(state.doc, d)) : null;
  const sendLabel = chat ? "发送给 Agent" : d.kind === "image" ? "生成图片" : "生成视频";
  const refItems = d.refs.map((id, i) => {
    const name =
      state.doc?.nodes.find((n) => n.asset === id)?.name ||
      (kindOfRef(id) === "audio" ? "参考音频 " : isVideo(id) ? "参考视频 " : "参考图 ") + (i + 1);
    return (
      '<div class="attachment' +
      (chat ? " inline-ref" : "") +
      '" title="' +
      esc(name) +
      '">' +
      thumb(id, "参考图 " + (i + 1)) +
      (chat
        ? "<span>" + esc(name) + "</span>"
        : d.kind === "video"
          ? "<small>" +
            (kindOfRef(id) === "audio"
              ? "音频"
              : isVideo(id)
                ? "视频"
                : ["image-to-video", "first-last-frame"].includes(refMode)
                  ? d.tailOnly || d.refs.slice(0, i).some((item) => kindOfRef(item) === "image")
                    ? "尾帧"
                    : "首帧"
                  : "参考 " + (i + 1)) +
            "</small>"
          : "") +
      button(
        "remove-ref",
        "X",
        kindOfRef(id) === "image" ? "移除参考图" : "移除参考素材",
        "",
        false,
        'data-index="' + i + '"',
      ) +
      "</div>"
    );
  });
  const videoSlots = d.kind === "video" && extended && (dock || compact) && !!model;
  const refs = videoSlots ? videoAttachments(d, state.caps, model, refItems) : refItems.join("");
  const token = selected
    ? '<div class="skill-token">' +
      icon("ScrollText", 14) +
      '<button data-act="recipe" data-id="' +
      selected.id +
      '">' +
      esc(selected.variants[d.skill.variant]?.name || selected.title) +
      "</button>" +
      button("remove-skill", "X", "移除技能") +
      "</div>"
    : "";
  const provider = chat
    ? '<button data-act="provider" class="provider" title="' +
      esc(d.model ? source + " · " + d.model : source) +
      '"><span>' +
      esc(source) +
      "</span>" +
      icon("ChevronDown", 12) +
      "</button>"
    : "";
  const pins =
    chat && d.mediaPins
      ? Object.entries(d.mediaPins)
          .map(
            ([kind, id]) =>
              '<div class="skill-token model-mention" data-pin="' +
              kind +
              '" title="' +
              esc(id) +
              '">' +
              icon(kind === "image" ? "Image" : "Video", 14) +
              "<span>" +
              esc(modelName(id)) +
              "</span>" +
              button(
                "clear-pin",
                "X",
                "移除指定" + (kind === "image" ? "图片" : "视频") + "模型",
                "",
                false,
                'data-kind="' + kind + '"',
              ) +
              "</div>",
          )
          .join("")
      : "";
  const modelToken = d.beforeModel
    ? '<div class="skill-token model-mention">' +
      icon("Box", 14) +
      "<span>" +
      esc(chat ? source + " · " + d.model : source) +
      "</span>" +
      button("clear-model", "X", "取消指定模型") +
      "</div>"
    : "";
  const brand = brandBadge(state.doc, d);
  el.innerHTML =
    (videoSlots && compact ? videoLibrary() : "") +
    (refs || token || modelToken || pins || brand
      ? '<div class="attachments">' + token + modelToken + pins + brand + refs + "</div>"
      : "") +
    '<div class="write-brief">' +
    cameraTrigger(d, true) +
    '<textarea id="prompt" aria-label="创作描述" aria-autocomplete="list" rows="2" maxlength="4000" placeholder="' +
    esc(
      example || d.cameraMove
        ? " "
        : optional
          ? d.kind === "video"
            ? "可直接使用参考素材生成，或补充画面描述"
            : "按所选分辨率放大参考图"
          : dock || compact
            ? "今天我们要创作什么"
            : hint,
    ) +
    '" data-optional="' +
    optional +
    '" data-example="' +
    esc(example) +
    '">' +
    esc(d.prompt) +
    "</textarea>" +
    (example
      ? '<div class="tab-hint"><span>' +
        (home && !selected ? "让 PAC Art  " : "") +
        esc(example) +
        "</span><kbd>Tab</kbd></div>"
      : "") +
    "</div>" +
    (dock || compact ? "" : parameters(state)) +
    '<div class="composer-tools">' +
    (compact
      ? ""
      : dock
        ? button("generation-options", "", summary, "generation-summary", true)
        : chat
          ? button("add-menu", "Plus", "添加文件、技能或资产")
          : button("attach", "Plus", "添加参考图")) +
    (dock && d.kind === "image" && !d.patch && d.mediaMode !== "upscale"
      ? button("generation-count", "Layers2", "生成数量", "generation-count", false)
      : "") +
    '<button data-act="mode" class="mode" aria-controls="art-modes" aria-expanded="false" aria-haspopup="menu">' +
    icon(glyph, 16) +
    "<span>" +
    label +
    "</span>" +
    icon("ChevronDown", 12) +
    "</button>" +
    (compact
      ? button("generation-options", "", "" + summary, "generation-summary", true)
      : extended && !dock
        ? button("generation-options", "SlidersHorizontal", "生成设置")
        : "") +
    cameraTrigger(d) +
    button("mention", "AtSign", "引用画布或素材库中的图片", "mention") +
    '<span class="spacer"></span>' +
    (chat && state.caps?.agents?.length ? provider : "") +
    (home && chat ? button("media-mode", "SquarePlay", "视频创作模式", "home-media") : "") +
    (dock || extended
      ? button(
          "preferences",
          compact ? modelGlyph(mediaId(model)) : "Box",
          displayModel + (d.draft ? " Draft" : ""),
          "media-preference",
          true,
          'aria-haspopup="listbox"',
        )
      : button("preferences", "Box", chat ? "模型偏好" : "模型偏好 · " + source, "media-preference")) +
    (quote
      ? '<small class="cost" aria-live="polite" title="' +
        esc(quote.specs + " · " + quote.label) +
        '">' +
        esc(compact ? quote.label.replace("预计 ", "").replace("预留上限 ", "≤") : quote.label) +
        "</small>"
      : "") +
    (!home && !dock && chat && !switching && !sending ? voiceButton() : "") +
    (switching && chat
      ? button("stop", "Square", "停止输出", "send interrupt", false, 'data-id="' + switching.id + '"')
      : button(
          "send",
          sending ? "Loader" : "ArrowUp",
          importing ? "正在读取参考素材" : sendLabel,
          "send" + (sending ? " busy" : ""),
          false,
          'data-busy="' + !!sending + '"',
        )) +
    "</div>";
  if ((dock || compact) && !videoSlots) {
    $(".write-brief", el).insertAdjacentHTML(
      "beforebegin",
      button(
        "attach",
        "ImagePlus",
        d.kind === "video"
          ? d.mediaMode || model?.maxReferenceVideos || model?.maxReferenceAudios || d.refs.length >= 2
            ? "参考素材"
            : d.refs.length && model?.modes.includes("first-last-frame")
              ? "尾帧"
              : "首帧"
          : "参考图",
        "dock-reference",
        true,
      ),
    );
    const attach = $(".dock-reference", el);
    if (d.refs.length) $(".attachments", el).append(attach);
    attach.hidden = !referenceCapacity(d, state.doc, state.caps);
  }
  state.kitSession?.refreshPicking?.();
  referenceOrder(el, state, () => compose(state));
  state.generators?.update();
  state.marks?.update();
  const input = $("#prompt");
  const cameraChip = $(".camera-chip", el);
  if (cameraChip) {
    input.style.textIndent = cameraChip.offsetWidth + 5 + "px";
    input.onscroll = () => {
      cameraChip.style.transform = "translateY(" + -input.scrollTop + "px)";
    };
  }
  if (home && chat && example && !selected) {
    const samples = [
      example,
      "设计一张美丽的婚礼海报",
      "制作一张高转化的电商产品图",
      "打造引人注目的社交媒体视觉",
      "设计一个令人惊艳的标志",
    ];
    let index = 0;
    const rotate = () => {
      if (!input.isConnected) return;
      if (!document.hidden && !input.value && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        input.dataset.example = samples[++index % samples.length];
        $(".tab-hint span", el).textContent = "让 PAC Art  " + input.dataset.example;
      }
      setTimeout(rotate, 4800);
    };
    setTimeout(rotate, 4800);
  }
  if (switching) el.dataset.running = "true";
  else delete el.dataset.running;
  resizeInput(input);
  if (focus || active) {
    input.focus({ preventScroll: true });
    if (focus) input.setSelectionRange(d.prompt.length, d.prompt.length);
    else input.setSelectionRange(start, end);
  }
}

export function modeMenu(anchor, state, selectKind, saveSkill) {
  menu(
    anchor,
    [
      ...Object.entries(modes).map(([key, [name, glyph]]) => [name, glyph, key, state.draft.kind === key]),
      "-",
      ["完整方案", "Lightbulb", "thinking", state.draft.mode === "thinking"],
      ["快速方案", "Zap", "fast", state.draft.mode === "fast"],
      "-",
      ["保存为设计技能", "Bookmark", "save"],
    ],
    (key) => {
      if (key === "fast" || key === "thinking") {
        state.draft.mode = key;
        storage.set("mode", key);
        return compose(state, true);
      }
      return key === "save" ? saveSkill() : selectKind(key);
    },
  );
}
export function providerMenu(anchor, state, showSettings) {
  const { draft: d, caps } = state;
  if (!caps) return showSettings();
  if (d.kind === "chat") {
    if (!caps.agents.length) return showSettings();
    const agent = findAgent(caps, d);
    const choices = caps.agents.map((a) => [a.name, "Bot", a, a === agent]);
    menu(
      anchor,
      [
        ...choices,
        "-",
        ...agent.models.map((m) => [m, "Box", m, d.model === m]),
        "-",
        ["连接设置", "Settings2", null],
      ],
      (action) => {
        if (!action) return showSettings();
        if (typeof action === "string") d.model = action;
        else {
          d.instanceId = action.instanceId;
          d.model = action.defaultModel;
        }
        storage.set("instance", d.instanceId);
        storage.set("model", d.model);
        compose(state);
      },
    );
    return;
  }
  preferences(anchor, state, showSettings);
}
function routes(caps) {
  return caps.image.order.filter((k) => (k === "router" ? caps.image.router : caps.image.installed[k]));
}
// A mention applies to the current draft only. Never persist it as a model preference.
export function modelOptions({ caps, draft, doc }) {
  if (!caps) return [];
  const row = (title, detail, choice) => ({
    tab: 3,
    id: "model:" + JSON.stringify(choice),
    title,
    detail,
    choice,
  });
  if (draft.kind === "chat") {
    const agents = caps.agents.flatMap((a) =>
      a.models.map((model) => row(model, a.name + " · 对话模型", { model, instanceId: a.instanceId })),
    );
    const media = ["image", "video"].flatMap((kind) => {
      const extended = kind === "image" ? caps.image?.models : caps.videoModels;
      return (extended ?? []).map((model) => {
        const pin = mediaId(model);
        return {
          ...row(pin, (kind === "image" ? "本次图片" : "本次视频") + " · " + summaryOf(model), { pin, kind }),
          alias: modelName(pin) + " " + modelKeywords(model),
        };
      });
    });
    return [...agents, ...media];
  }
  const images = draft.kind === "image";
  const count = referenceCount(doc, draft);
  const providers =
    images && !count
      ? routes(caps)
          .filter((k) => k !== "router")
          .map((tool) => row(toolNames[tool], "图片生成 · " + toolNames[tool], { tool, mediaModel: "" }))
      : [];
  return [
    ...providers,
    ...mediaModels(caps, draft.kind)
      .filter((m) => (images ? count <= m.maxReferences : canSwitchTo(draft, caps, mediaId(m))))
      .map((m) => ({
        ...row(mediaId(m), summaryOf(m), { tool: images ? "router" : "", mediaModel: mediaId(m) }),
        alias: modelKeywords(m),
      })),
  ];
}
export function preferences(anchor, state, showSettings) {
  if (!state.caps) return showSettings();
  if (state.draft.kind === "chat" && (state.caps.image?.models || state.caps.videoModels))
    return agentPicker(anchor, state, showSettings);
  return pickModel(anchor, state, showSettings, () => {
    compose(state);
    state.updateProposalModels?.();
  });
}

function windowModels({ caps, draft, doc, loading, sending }) {
  if (!caps?.image?.models && !caps?.videoModels) return "";
  const field = (kind) => {
    const list = mediaModels(caps, kind);
    if (!list.length) return "";
    const images = kind === "image";
    const editing = draft.kind === kind;
    const current = editing ? requestedModel(draft, caps) : caps.selection?.[kind];
    const refs = editing ? referenceCount(doc, draft) : 0;
    const compatible = (m) =>
      !editing || (images ? refs <= (m?.maxReferences ?? 0) : canSwitchTo(draft, caps, mediaId(m) ?? ""));
    const label = images ? "图片" : "视频";
    const defaults = images ? caps.image.router : caps.video;
    const locked = loading || sending || (editing && draft.draftJob);
    const entry = (model, id, name) =>
      '<option value="' +
      esc(id) +
      '"' +
      (id === (current || "") ? " selected" : "") +
      (!compatible(model) ? " disabled" : "") +
      ">" +
      esc(name) +
      "</option>";
    return (
      "<label><span>" +
      label +
      " · " +
      list.length +
      '</span><select aria-label="本窗口' +
      label +
      '模型" data-window-model="' +
      kind +
      '" ' +
      (locked ? "disabled" : "") +
      ">" +
      entry(defaults, "", "跟随 ACO") +
      (current && !list.some((m) => mediaId(m) === current)
        ? '<option selected disabled value="">请重新选择模型</option>'
        : "") +
      list.map((m) => entry(m, mediaId(m), modelName(mediaId(m)))).join("") +
      "</select></label>"
    );
  };
  const fields = field("image") + field("video");
  return fields
    ? '<h3>本窗口生成模型</h3><div class="window-models">' +
        fields +
        "</div><p>用于图像和视频模式，保存在当前标签页。Agent 的自动选择和模型偏好单独设置。</p>"
    : "";
}

export function settings(state) {
  const { caps, draft, loading } = state;
  const agent = findAgent(caps, draft);
  const image = caps?.image;
  const order = image?.order
    .map((k) =>
      k === "router"
        ? image.router?.id || "PAC Router（不可用）"
        : toolNames[k] + (image.installed[k] ? "" : "（未安装）"),
    )
    .join(" → ");
  const fields = agent
    ? '<div class="settings-row">' +
      select(
        "instanceId",
        caps.agents.map((a) => [a.instanceId, a.name]),
        draft.instanceId,
        "设计 Agent",
      ) +
      select("model", agent.models, draft.model, "对话模型") +
      "</div>"
    : caps?.preview
      ? "<p>本机已连接 ACO 媒体生成。可直接选择图片或视频，设计对话需在 PAC 桌面中使用已登录的 Agent。</p>"
      : "<p>请在 PAC 设置中启用并登录支持文本生成的 Agent。</p>";
  const modal = dialog(
    "连接设置",
    '<section class="settings"><h3>设计 Agent</h3>' +
      fields +
      "<p>方案使用你选择的 Agent 和模型。会发送需求、技能、近期对话、图层信息及参考图的名称、生成描述、尺寸和配色。生成图片或视频时才会发送参考图像。</p>" +
      "<h3>ACO 媒体生成</h3><dl><dt>图片顺序</dt><dd>" +
      esc(order || "未启用") +
      "</dd>" +
      "<dt>参考图编辑</dt><dd>" +
      esc(image?.router?.maxReferences ? image.router.id : "需启用支持参考图的模型") +
      "</dd><dt>视频</dt><dd>" +
      esc(caps?.video?.model || "未启用") +
      "</dd>" +
      "</dl>" +
      windowModels(state) +
      "<p>在 ACO 的「媒体生成」设置中调整默认模型后，点击「刷新配置」。生成会使用账户额度。</p>" +
      (!caps
        ? '<p class="warning">' +
          (loading ? "正在读取配置…" : "未连接到 ACO 创作服务。请从支持 PAC Art 的 PAC 桌面打开。") +
          "</p>"
        : "") +
      "</section>",
    button("refresh", "RefreshCw", "刷新配置", "secondary", true, loading ? "disabled" : "") +
      button("done", "", "完成", "primary", true),
  );
  modal.dataset.panel = "settings";
  const options = $(".window-models", modal);
  if (options)
    options.onchange = (e) => {
      const field = e.target,
        kind = field.dataset.windowModel;
      if (!kind || field.disabled || field.selectedOptions[0]?.disabled) return;
      if (state.draft !== draft || state.sending || state.loading) return settings(state);
      useModel(state, kind, field.value, kind === "image" && field.value ? "router" : "");
      compose(state);
      state.updateProposalModels?.();
    };
}
// Check predicted file types before storing them and real IDs after decoding.
// A rejected item must not change the video mode or consume a project slot.
export function referenceProblem(state, id, slot) {
  const { caps, doc } = state;
  const draft = { ...state.draft };
  if (draft.refs.includes(id)) return "已在参考素材中。";
  if (draft.kind === "video" && slot?.group && !chooseGroup(draft, caps, slot.group))
    return "当前参考素材不兼容，请先移除。";
  if (!acceptsReference(draft, caps, id)) return "当前模型或模式不支持这份参考素材，或数量已达上限。";
  if (draft.patch) return "局部修改仅使用当前选定的图片。";
  if (projectLogo(doc, draft) === id) return "项目品牌已引用此 Logo。";
  if (!referenceCapacity(draft, doc, caps)) return "已达到参考图数量上限。";
}
function appendReference({ draft, caps }, id, slot) {
  const { refs } = draft;
  if (draft.kind === "video" && slot?.group) chooseGroup(draft, caps, slot.group);
  if (draft.kind === "video" && kindOfRef(id) === "image" && draft.tailOnly) {
    refs.splice(Math.max(0, frameIndices(draft)[0] ?? 0), 0, id);
    delete draft.tailOnly;
  } else {
    if (slot?.type === "end" && draft.kind === "video" && !frameIndices(draft).length) draft.tailOnly = true;
    refs.push(id);
  }
}
export function batchProblem(state, ids, slot) {
  const draft = { ...state.draft, refs: [...state.draft.refs] };
  const trial = { doc: state.doc, caps: state.caps, draft };
  for (const id of ids) {
    const problem = referenceProblem(trial, id, slot);
    if (problem) return problem;
    appendReference(trial, id, slot);
  }
}
export function addRefs(state, ids, slot) {
  // Validate the whole selection before changing frame roles or reference order.
  const problem = batchProblem(state, ids, slot);
  if (problem) return toast(problem);
  for (const id of ids) appendReference(state, id, slot);
  compose(state, true);
  return true;
}
export function addRef(state, id, slot) {
  return addRefs(state, [id], slot);
}

export async function importingReferences(state, processFiles) {
  const { draft, doc } = state;
  if (state.sending || state.refImport?.draft === draft) return toast("正在处理素材，请稍候。");
  const kind = draft.kind,
    page = doc?.pageId,
    model = activeMedia(draft, state.caps);
  const batch = { draft };
  state.refImport = batch;
  const current = () =>
    state.refImport === batch &&
    state.draft === draft &&
    state.doc === doc &&
    page === doc?.pageId &&
    draft.kind === kind &&
    activeMedia(draft, state.caps) === model;
  try {
    compose(state);
    const result = await processFiles(current);
    if (current()) return result;
  } finally {
    if (state.refImport === batch) {
      delete state.refImport;
      if (state.draft === draft) compose(state);
    }
  }
}
