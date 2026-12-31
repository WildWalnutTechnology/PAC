import { nativeDimensions } from "./imagePanel.js";
import { esc, icon } from "./common.js";
import {
  batchCounts,
  maskStyle,
  imageModes,
  modelName,
  mediaId,
  qualityNames,
  sizeNames,
  backgroundNames,
} from "./mediaModels.js";
import { mediaQuote } from "./quotes.js";
import { referenceCount } from "./kitData.js";
const option = (key, title, items, value) =>
  items.length > 1
    ? "<label><span>" +
      esc(title) +
      '</span><select data-native="' +
      key +
      '" aria-label="' +
      esc(title) +
      '">' +
      items
        .map(
          ([v, name]) =>
            '<option value="' +
            esc(v) +
            '"' +
            (String(v) === String(value) ? " selected" : "") +
            ">" +
            esc(name) +
            "</option>",
        )
        .join("") +
      "</select></label>"
    : "";
const select = (key, title, list, value, names = {}, placeholder = "默认") =>
  option(key, title, [["", placeholder], ...(list ?? []).map((item) => [item, names[item] || item])], value);
const chips = (key, title, items, value) =>
  "<h3>" +
  title +
  '</h3><div class="generation-choices native-chips">' +
  items
    .map(
      ([val, title]) =>
        '<button data-native="' +
        key +
        '" data-value="' +
        esc(val) +
        '" aria-pressed="' +
        (val === value) +
        '">' +
        esc(title) +
        "</button>",
    )
    .join("") +
  "</div>";

export function modelControls(state, opts) {
  const d = state.draft,
    m = opts.model;
  if (!m || !Array.isArray(d.kind === "image" ? state.caps?.image.models : state.caps?.videoModels))
    return "";
  const video = d.kind === "video";
  const masked = maskStyle(d, m);
  const binary = (field, label) =>
    option(
      field,
      label,
      [
        ["", "模型默认"],
        ["true", "开启"],
        ["false", "关闭"],
      ],
      d[field],
    );
  const amount = mediaQuote(d, state.caps, referenceCount(state.doc, d));
  const intro =
    '<button data-act="open-media" title="切换模型" class="native-rate">' +
    icon("Box", 15) +
    "<span>" +
    esc(modelName(mediaId(m))) +
    "</span>" +
    icon("ChevronDown", 12) +
    "<small>" +
    esc(amount?.label || "按使用量计费") +
    "</small></button>";
  let chipsHtml = "",
    fields = "";
  if (!video && m.modes?.includes("upscale") && !d.patch)
    fields += select("mediaMode", "生成模式", ["upscale"], d.mediaMode, imageModes, "自动 · 文本或参考图");
  if (video) {
    if (m.draft)
      fields += option(
        "draft",
        "出片方式",
        [
          ["", "直接生成"],
          ["true", "先出 480p 草稿"],
        ],
        d.draft || "",
      );
    if (m.multiShots) fields += binary("multiShots", "多镜头");
    if (m.thinking) fields += binary("thinking", "智能构思");
    if (m.watermark) fields += binary("watermark", "视频水印");
    if (m.returnLastFrame) fields += binary("returnLastFrame", "返回尾帧");
    if (m.taskTypes && opts.mode === "reference-to-video")
      fields += select("taskType", "参考方式", m.taskTypes, d.taskType, {
        auto: "自动判断",
        reference: "仅作参考",
      });
    if (m.promptExpansion) fields += binary("promptExpansion", "提示词扩写");
    if (opts.mode === "reference-to-video" && m.speeds)
      fields += select("speed", "生成速度", m.speeds, d.speed, { default: "标准", flash: "快速" });
    if (m.formats) fields += select("format", "视频格式", m.formats, d.format, { mp4: "MP4", mov: "MOV" });
  } else {
    if (m.qualities)
      chipsHtml += chips(
        "quality",
        "质量",
        ["auto", "high", "medium", "low"]
          .filter((x) => m.qualities.includes(x))
          .map((x) => [x, qualityNames[x]]),
        d.quality || "low",
      );
    if (m.qualities || m.sizes?.length) {
      chipsHtml += nativeDimensions(d, m);
      if (m.sizes?.length) {
        const custom = /^\d+x\d+$/.test(d.size);
        fields += select(
          "size",
          "模型画幅",
          custom ? [...m.sizes, d.size] : m.sizes,
          d.size,
          custom ? { ...sizeNames, [d.size]: "自定义" } : sizeNames,
          "按比例生成",
        );
      }
    }
    if (d.patch && m.mask)
      fields += option(
        "maskStyle",
        "编辑方式",
        [["mask", "蒙版重绘"], ...(m.markup ? [["markup", "标注参考"]] : []), ["none", "仅提示词"]],
        masked || "none",
      );
    if (m.thinkingLevels || (masked && m.maskHold))
      fields += select(
        "thinkingLevel",
        "思考程度",
        m.thinkingLevels ?? ["minimal", "medium", "high"],
        d.thinkingLevel,
        { minimal: "最低", medium: "中", high: "高" },
      );
    if (d.mediaMode !== "upscale") {
      fields += select("background", "背景", m.backgrounds, d.background, backgroundNames);
      if (m.promptExpansion)
        fields += option(
          "promptExpansion",
          "提示词扩写",
          [
            ["", "模型默认"],
            ["true", "开启"],
            ["false", "关闭"],
          ],
          d.promptExpansion,
        );
    }
    const formats = d.mediaMode === "upscale" || (masked && m.maskHold) ? ["png", "jpeg", "webp"] : m.formats;
    const compatible =
      d.background === "transparent"
        ? formats?.filter((format) => format === "png" || (format === "webp" && !m.maskHold))
        : formats;
    fields += select("format", "原始格式", compatible, d.format, { jpeg: "JPEG", png: "PNG", webp: "WebP" });
  }
  if (m.seed || (masked && m.maskHold))
    fields +=
      '<label><span>随机种子</span><input type="number" inputmode="numeric" min="0" max="2147483647" value="' +
      esc(d.seed) +
      '" aria-label="随机种子" data-native="seed" placeholder="随机"></label>';
  const avoid =
    m.negativePrompt && !(m.model === "veo-3.1" && opts.mode === "reference-to-video")
      ? '<label class="avoid"><span>负面提示词</span><textarea data-native="negativePrompt" aria-label="负面提示词" rows="2" maxlength="2000" placeholder="不想出现的物品或效果">' +
        esc(d.negativePrompt) +
        "</textarea></label>"
      : "";
  const help =
    video && d.mediaMode
      ? '<small class="native-note">' +
        esc(
          [
            d.mediaMode === "video-extend"
              ? "请添加要延长的视频"
              : d.mediaMode === "video-to-video"
                ? "请添加原视频，再描述想修改的地方"
                : "请添加参考素材",
            m.maxReferenceImages && "图片 ≤ " + m.maxReferenceImages,
            m.maxReferenceVideos &&
              "视频 ≤ " +
                (m.model === "muse-video-2" && d.mediaMode === "video-extend" ? 1 : m.maxReferenceVideos),
            m.maxReferenceAudios && "音频 ≤ " + m.maxReferenceAudios,
            m.inputVideoCap && "视频总时长 ≤ " + m.inputVideoCap + " 秒",
            m.extendSeconds && d.mediaMode === "video-extend" && "续写 " + m.extendSeconds + " 秒",
          ]
            .filter(Boolean)
            .join(" · "),
        ) +
        "</small>"
      : "";
  if (video)
    return (
      help +
      (fields || avoid
        ? '<details class="local-output advanced-video"><summary>高级设置</summary><div class="native-fields">' +
          fields +
          avoid +
          "</div></details>"
        : "") +
      intro
    );
  return intro + chipsHtml + '<div class="native-fields">' + fields + avoid + "</div>" + help;
}

export function setNativeOption(d, field, value, model) {
  if (
    ![
      "mediaMode",
      "quality",
      "size",
      "audio",
      "background",
      "format",
      "count",
      "seed",
      "duration",
      "promptExpansion",
      "negativePrompt",
      "draft",
      "thinking",
      "multiShots",
      "watermark",
      "returnLastFrame",
      "taskType",
      "speed",
      "maskStyle",
      "thinkingLevel",
    ].includes(field)
  )
    return;
  if (field === "draft") d.resolution = value === "true" ? "480p" : "";
  if (field === "maskStyle") {
    delete d.thinkingLevel;
    delete d.seed;
    delete d.format;
    d.resolution = "";
  }
  if (field === "mediaMode") {
    delete d.speed;
    d.ratio = "";
    d.duration = "";
    d.resolution = "";
    delete d.negativePrompt;
    if (value === "upscale") {
      d.count = 1;
      d.resolution = "2K";
      delete d.background;
      delete d.output;
      delete d.mask;
    }
    delete d.format;
  }
  if (field === "size" && value) d.ratio = "";
  if (
    field === "background" &&
    value === "transparent" &&
    (d.format === "jpeg" || (model?.maskHold && d.format === "webp"))
  )
    d.format = "png";
  if (field === "format" && value === "jpeg" && d.background === "transparent") delete d.background;
  if (value === "") delete d[field];
  else if (
    ["audio", "promptExpansion", "draft", "thinking", "multiShots", "watermark", "returnLastFrame"].includes(
      field,
    )
  )
    d[field] = value === "true";
  else if (field === "count" || field === "seed") d[field] = Number(value);
  else d[field] = value;
}

export function imageCount(d) {
  if (d.patch || d.mediaMode === "upscale") return "";
  return (
    '<h3>生成数量</h3><div class="generation-choices batch-counts">' +
    batchCounts
      .map(
        (count) =>
          '<button data-native="count" data-value="' +
          count +
          '" aria-pressed="' +
          ((d.count || 1) === count) +
          '">' +
          count +
          " 张</button>",
      )
      .join("") +
    "</div>"
  );
}
