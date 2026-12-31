import { nativeSizeError } from "./nativeSize.js";
import {
  activeMedia,
  kindOfRef,
  mediaId,
  requestedModel,
  videoMode,
  videoTiming,
  videoRatios,
  modelLimit,
  maskStyle,
} from "./mediaModels.js";
import { deckValue, paletteValue, prototypeValue, shotValue, skillValue } from "./deliverables.js";
export const works = [
  [
    "alpine",
    "户外旅行海报",
    "设计",
    "image",
    "4:3",
    "为 Alpine 徒步节设计一张瑞士平面风格的旅行海报。晴蓝天空和雪山占据画面，草坡上有一位橙衣徒步者，黄油色大标题 Alpine 像从山脊后升起。",
  ],
  [
    "juju",
    "饮品广告大片",
    "电商",
    "image",
    "4:3",
    "制作一张西柚汽水广告主视觉。近景粉色罐身、醒目的红色 JUJU 标志、鲜切西柚与飞溅水滴，硬光凝住每个细节，橙红色背景。",
  ],
  [
    "mori",
    "品牌包装系统",
    "品牌",
    "chat",
    "1:1",
    "为抹茶品牌 Mori 策划一套包装与社交媒体视觉。围绕米白、橄榄绿和纸张肌理，给出包装样机和两张同系列海报。",
  ],
  [
    "orbit",
    "电影感视频",
    "视频",
    "video",
    "16:9",
    "火星黄昏，橙色宇航服的探索者抬头望向地平线。镜头缓缓推近头盔，玻璃上映出蓝色星球，风吹动红色尘埃，35 毫米电影质感。",
  ],
  [
    "moon",
    "童话绘本插画",
    "插画",
    "image",
    "4:3",
    "画一幅温柔的儿童绘本插画。巨大白兔和戴红围巾的小女孩在星空下相遇，草地开满雏菊，群青色天空，彩铅、蜡笔和剪纸肌理。",
  ],
  [
    "voile",
    "香水产品摄影",
    "电商",
    "image",
    "3:4",
    "为琥珀色香水 VOILE 拍一张极简静物。黑色几何瓶盖、象牙色石灰岩和一朵粉橙色马蹄莲，透过玻璃的斑驳阳光照在暖白背景上。",
  ],
  [
    "fly",
    "云海来信",
    "插画",
    "image",
    "3:4",
    "夏日旅行插画，一架很小的红色螺旋桨飞机划过壮阔的积雨云，凝结尾迹绕成柔软的环，青蓝色天空和复古绘本颗粒。",
  ],
  [
    "bloom",
    "Bloom 黑胶封套",
    "设计",
    "image",
    "3:4",
    "设计 Bloom 的首张黑胶唱片封套。深蓝底色，橘红色丝网印刷百合剪影，顶部奶白色粗体 Bloom，边缘有旧纸磨损痕迹。",
  ],
  [
    "gold",
    "夏季时装特辑",
    "品牌",
    "image",
    "3:4",
    "为夏季时装系列制作广告大片。侧面人像、明黄色褶皱宽檐帽、琥珀耳饰和浅色亚麻套装，强烈日光勾勒轮廓，背景保持温暖。",
  ],
  [
    "palm",
    "午后建筑",
    "设计",
    "image",
    "3:4",
    "用极简构图表现夏日建筑，透过粉色拱门看向陶土墙面与高大的棕榈树，饱和蓝天，锐利光影，低角度建筑摄影。",
  ],
  [
    "cycle",
    "毛绒骑手",
    "插画",
    "image",
    "3:4",
    "创作一个圆润毛茸茸的蓝色小精灵，骑着黄色迷你自行车，柠檬色背景，夸张眼睛，柔和立体光，俏皮的玩具造型。",
  ],
  [
    "motel",
    "夜行，霓虹与雨",
    "视频",
    "video",
    "16:9",
    "入夜雨后的湖边旅馆，一辆深红色老跑车停在霓虹灯下。缓慢横移，车尾灯亮起，湿沥青倒映蓝绿与洋红的灯光，远处山雾轻轻流动。",
  ],
  [
    "pista",
    "开心果冰淇淋",
    "电商",
    "image",
    "3:4",
    "夏日甜品海报，三颗手工开心果冰淇淋叠在金黄脆筒上，明亮蓝天，近景真实质感，顶部用绿色手写体写 Pista。",
  ],
  [
    "form",
    "实验字体海报",
    "设计",
    "image",
    "3:4",
    "做一张实验性平面展览海报。饱和紫色背景，巨大的亮黄窄体字 FORM 与流动的镀铬金属雕塑交错，加入轻微印刷噪点。",
  ],
].map(([key, title, category, kind, ratio, prompt]) => ({
  key,
  title,
  category,
  kind,
  ratio,
  prompt,
  src: "templates/" + key + ".webp",
}));

export const tools = [
  ["cutout", "发丝去背", "Scissors", "上传人像，去除背景并尽量保留发丝"],
  ["extend", "延长视频", "Film", "直接续写原片，或从尾帧继续拍摄"],
  ["clarify", "变清晰", "ImageUpscale", "上传图片，增强原图清晰度"],
  ["edit", "精准编辑", "WandSparkles", "在画布选区内修改图片"],
  ["mockup", "实物效果", "Shirt", "把设计放在实物上查看效果"],
  ["video", "视频生成", "Clapperboard", "使用 ACO 视频服务"],
  ["image", "图片生成", "ImagePlus", "使用 ACO 图片服务"],
  ["animate", "图生视频", "ImagePlay", "用一张图作为起始帧"],
  ["web", "网站设计", "PanelsTopLeft", "从模板开始设计网站首屏"],
  ["layout", "智能排版", "LayoutTemplate", "生成可编辑的图文版式"],
];
export const toolNames = { codex: "Codex", antigravity: "Antigravity", router: "PAC Router" };
export const imageRatios = ["1:1", "16:9", "9:16", "4:3", "3:4"];
const editRules = {
  x: [-1e6, 1e6],
  y: [-1e6, 1e6],
  w: [1, 32768],
  h: [1, 32768],
  fontSize: [4, 1600],
  opacity: [0, 1],
  angle: [-360, 360],
};
function checkedEdit(entry) {
  const { layer, ...changes } = entry;
  if (!Number.isInteger(layer) || layer < 1 || layer > 6 || !Object.keys(changes).length) throw Error();
  for (const [key, value] of Object.entries(changes)) {
    if (Object.hasOwn(editRules, key)) {
      const [low, high] = editRules[key];
      if (!Number.isFinite(value) || value < low || value > high) throw Error();
    } else if (key === "text" && typeof value === "string" && value.length <= 8000) continue;
    else if (key === "color" && typeof value === "string" && /^#[\da-f]{6}$/i.test(value)) continue;
    else if (key === "align" && ["left", "center", "right"].includes(value)) continue;
    else if (["bold", "italic"].includes(key) && typeof value === "boolean") continue;
    else throw Error();
  }
  return { layer, changes };
}
function question(raw) {
  try {
    const q = JSON.parse(raw);
    if (
      !q ||
      typeof q.text !== "string" ||
      !q.text.trim() ||
      q.text.length > 180 ||
      !Array.isArray(q.options)
    )
      return;
    const options = [
      ...new Set(
        q.options.filter((v) => typeof v === "string" && v.trim() && v.length <= 90).map((v) => v.trim()),
      ),
    ].slice(0, 6);
    const input =
      typeof q.input === "string" && q.input.trim() ? q.input.trim().slice(0, 90) : "其他，请填写…";
    return { text: q.text.trim(), multi: q.multi === true, options, input };
  } catch {
    return;
  }
}

export function parseReply(text) {
  let skillDraft, deck;
  const questions = [],
    next = [],
    lines = [],
    actions = [];
  let title = "",
    shared = false,
    asking = false;
  const labels = [],
    choices = [],
    shots = [];
  let palette,
    prototype,
    motion,
    discovery = "";
  for (const line of text.split("\n")) {
    const row = line
      .trim()
      .replace(/^(?:[-*] |\d+[.)] )/, "")
      .replace(/^\*\*|\*\*$/g, "")
      .replace(/^`|`$/g, "");
    const control =
      /^(QUESTION|NEXT|TITLE|REFERENCE|LABEL|PALETTE|SHOT|SCREENSET|OPTION|DISCOVER|MOTION|SKILLFILE|DECK)\s*\|\s*(.*)$/i.exec(
        row,
      );
    if (control) {
      const value = control[2].trim();
      switch (control[1].toLowerCase()) {
        case "deck":
          try {
            deck = deckValue(value);
          } catch {
            lines.push("演示文稿的页面不完整，请让 Agent 重新编排。");
          }
          break;
        case "skillfile":
          try {
            skillDraft = skillValue(value);
          } catch {
            lines.push("技能草稿缺少名称或正文，请让 Agent 重新整理。");
          }
          break;
        case "motion":
          try {
            const spec = JSON.parse(value);
            const field = (k, n) => (typeof spec[k] === "string" ? spec[k].slice(0, n) : "");
            const color = (k, def) => (/^#[a-f\d]{6}$/i.test(spec[k]) ? spec[k] : def);
            motion = {
              title: field("title", 50),
              detail: field("detail", 32),
              background: color("background", "#182230"),
              accent: color("accent", "#fa6c26"),
              surface: color("surface", "#fff7e0"),
              ratio: ["16:9", "9:16", "1:1"].includes(spec.ratio) ? spec.ratio : "16:9",
              form: ["box", "cylinder", "bottle", "sphere", "panel"].includes(spec.form) ? spec.form : "box",
            };
          } catch {
            lines.push("动效设置不完整，仍可查看分镜。");
          }
          break;
        case "palette":
          try {
            palette = paletteValue(value);
          } catch {
            lines.push("配色格式不完整，请让 Agent 重新给出色卡。");
          }
          break;
        case "screenset":
          try {
            prototype = prototypeValue(value);
          } catch {
            lines.push("原型页面或跳转目标不完整，请重新生成原型。");
          }
          break;
        case "shot":
          if (shots.length < 24)
            try {
              shots.push(shotValue(value, shots.at(-1)));
            } catch {
              lines.push("镜头时间或描述无效，已略过该镜头。");
            }
          break;
        case "option": {
          const a = /^([1-4])\s*\|\s*(\*?)\s*([^|]{1,180})$/.exec(value);
          if (a) choices[Number(a[1]) - 1] = { recommended: a[2] === "*", reason: a[3].trim() };
          break;
        }
        case "discover":
          discovery = value.slice(0, 90);
          break;
        case "question": {
          asking = true;
          const q = question(value);
          if (q && questions.length < 4) questions.push(q);
          else if (!q) lines.push("请补充具体要求后继续。");
          break;
        }
        case "title":
          title = value.slice(0, 72);
          break;
        case "next":
          if (value && next.length < 3) next.push(value.slice(0, 120));
          break;
        case "reference":
          shared = value === "1";
          break;
        case "label": {
          const result = /^([1-4])\s*\|\s*(.{1,72})$/.exec(value);
          if (result) labels[Number(result[1]) - 1] = result[2].trim();
          break;
        }
      }
      continue;
    }
    const match = /^(IMAGE|VIDEO)\s*\|\s*(\d{1,2}:\d{1,2})\s*\|\s*(.+)$/i.exec(row);
    if (match && actions.length < 4) {
      actions.push({ kind: match[1].toLowerCase(), ratio: match[2], prompt: match[3].trim().slice(0, 4000) });
    } else if (row.startsWith("EDIT|") && actions.length < 4) {
      try {
        const entries = JSON.parse(row.slice(5));
        if (!Array.isArray(entries) || !entries.length || entries.length > 6) throw Error();
        const edits = entries.map(checkedEdit);
        if (new Set(edits.map((e) => e.layer)).size !== edits.length) throw Error();
        actions.push({ kind: "edit", edits });
      } catch {
        lines.push("修改建议中有不支持的属性，请让 Agent 重新描述。");
      }
    } else if (row.startsWith("LAYOUT|") && actions.length < 4) {
      try {
        const layers = JSON.parse(row.slice(7));
        if (!Array.isArray(layers) || !layers.length || layers.length > 24) throw Error();
        const nodes = layers.map(({ kind, x, y, w, h, text, fontSize, color }) => {
          if (
            !["text", "rect", "ellipse"].includes(kind) ||
            ![x, y, w, h].every(Number.isFinite) ||
            x < 0 ||
            y < 0 ||
            w < 1 ||
            h < 1 ||
            x + w > 820 ||
            y + h > 1020 ||
            typeof color !== "string" ||
            !/^#[\da-f]{6}$/i.test(color)
          )
            throw Error();
          return {
            kind,
            x,
            y,
            w,
            h,
            color,
            ...(kind === "text" && {
              text: String(text ?? "").slice(0, 2000),
              fontSize: Math.max(8, Math.min(400, Number(fontSize) || 32)),
            }),
          };
        });
        actions.push({ kind: "layout", nodes });
      } catch {
        lines.push("未能解析这份版式，请让 Agent 重新排版。");
      }
    } else if (!row.startsWith("```")) lines.push(line);
  }
  if (asking) discovery = "";
  if (asking || discovery) skillDraft = undefined;
  if (asking || discovery || skillDraft) deck = undefined;
  if (asking || discovery || skillDraft || deck) {
    palette = prototype = motion = undefined;
    shots.length = 0;
    actions.length = 0;
    next.length = 0;
  }
  for (const [i, label] of labels.entries()) if (label && actions[i]) actions[i].label = label;
  for (const [i, choice] of choices.entries())
    if (choice && actions[i]?.kind === "image") actions[i].choice = choice;
  return {
    text: lines.join("\n").trim(),
    actions,
    title,
    next,
    questions,
    ...(deck && { deck }),
    palette,
    prototype,
    motion,
    shots,
    discovery,
    skillDraft,
    shared: !actions.some((a) => a.choice) && shared && actions[0]?.kind === "image" && actions.length > 1,
  };
}

export function mediaChoices(kind, caps, tool, referenceCount, options = {}) {
  const d = { ...options, kind };
  const model = activeMedia(d, caps);
  const requested = requestedModel(d, caps);
  const none = { ratios: [], resolutions: [], durations: [], maxReferences: 0, allowed: false };
  if (requested && !model) return none;
  if (kind === "video") {
    if (!model) return none;
    const mode = videoMode(d, model, referenceCount);
    if (mode === "draft-to-video") {
      const resolutions = model.resolutions.filter((s) => ["1080p", "4k"].includes(s));
      return {
        ...none,
        model,
        mode,
        resolutions,
        allowed: model.draft && !!d.draftJob && referenceCount === 0 && resolutions.includes(d.resolution),
      };
    }
    const refs = mode === "reference-to-video";
    const extending = mode === "video-extend";
    const edit = mode === "video-to-video";
    const multi = refs || edit || extending;
    const videos = d.refs?.filter((id) => kindOfRef(id) === "video").length || 0;
    const audios = d.refs?.filter((id) => kindOfRef(id) === "audio").length || 0;
    const images = referenceCount - videos - audios;
    const { durations, auto } = videoTiming(d, model, mode);
    return {
      model,
      mode,
      ratios: videoRatios(model, mode, videos > 0),
      resolutions:
        d.draft && model.draft
          ? ["480p"]
          : extending && model.extendSeconds
            ? ["720p"]
            : (model.resolutions ?? []),
      durations,
      auto,
      maxReferences: modelLimit({ ...d, mediaMode: mode }, caps),
      allowed:
        !d.tailOnly &&
        model.modes.includes(mode) &&
        (multi
          ? referenceCount > 0 &&
            images <= (model.maxReferenceImages ?? 0) &&
            videos <= (model.maxReferenceVideos ?? 0) &&
            audios <= (model.maxReferenceAudios ?? 0) &&
            (!(edit || extending) || videos > 0) &&
            !(extending && ["veo-3.1-fast", "muse-video-2"].includes(model.model) && videos !== 1) &&
            !(refs && model.model === "wan2.6-video" && (!videos || audios))
          : !videos &&
            (!audios || (model.model === "wan2.6-video" && audios === 1)) &&
            ["text-to-video", "image-to-video", "first-last-frame"][images] === mode),
    };
  }
  const image = caps?.image,
    upscale = d.mediaMode === "upscale";
  const useRouter =
    !!requested ||
    referenceCount > 0 ||
    tool === "router" ||
    upscale ||
    (!tool && image?.order.length === 1 && image.order[0] === "router");
  const enabled = image?.order?.filter((item) => (item === "router" ? model : image.installed[item])) ?? [];
  const resolutions = Object.keys(model?.prices ?? {});
  return {
    model: useRouter ? model : undefined,
    ratios: useRouter ? (upscale || d.size ? [] : (model?.ratios ?? [])) : imageRatios,
    resolutions: useRouter
      ? upscale
        ? resolutions.filter((s) => ["2K", "4K", "8K"].includes(s))
        : maskStyle(d, model) && model?.maskHold
          ? resolutions.filter((s) => ["1K", "2K"].includes(s))
          : resolutions
      : [],
    durations: [],
    maxReferences: modelLimit(d, caps),
    allowed: useRouter
      ? !!model &&
        referenceCount <= model.maxReferences &&
        (!upscale || (model.modes?.includes("upscale") && referenceCount === 1))
      : tool
        ? enabled.includes(tool)
        : enabled.length > 0,
  };
}

export function renderRequest(options, caps, references) {
  const {
    kind,
    prompt,
    tool,
    ratio,
    resolution,
    duration,
    size,
    quality,
    background,
    format,
    negativePrompt,
    seed,
    promptExpansion,
    audio,
  } = options;
  const pinned = requestedModel(options, caps);
  const route =
    kind === "image" && (references.length || pinned || options.mediaMode === "upscale") ? "router" : tool;
  const choices = mediaChoices(kind, caps, route, references.length, options);
  if (pinned && !choices.model) throw Error("所选模型已不可用，请重新选择模型。");
  if (kind === "video" && options.tailOnly) throw Error("已添加尾帧，请再添加首帧。");
  if (!choices.allowed)
    throw Error(
      references.length || options.mediaMode
        ? "当前模型不支持这些参考素材，请调整素材或切换生成模式。"
        : "请先在 ACO 设置的「媒体生成」中启用可用工具和模型。",
    );
  const m = choices.model;
  const named = kind === "video" ? caps.videoModels : caps.image?.models;
  const masked = maskStyle(options, m);
  if (choices.mode === "draft-to-video")
    return {
      kind,
      prompt,
      model: mediaId(m),
      revision: caps.revision,
      mode: choices.mode,
      draftJob: options.draftJob,
      resolution,
      ...(m.formats?.includes(format) && { format }),
    };
  if (kind === "image" && size && named && m) {
    const error = nativeSizeError(size, m);
    if (error) throw Error(error);
  }
  if (m?.qualities?.length && prompt.trim().length < 2) throw Error("请至少输入两个字的描述。");
  return {
    revision: caps.revision,
    kind,
    prompt,
    ...(named && m && { model: mediaId(m) }),
    ...(kind === "image" && route ? { tool: route } : {}),
    ...(choices.ratios.includes(ratio) && { ratio }),
    ...(options.draft && m?.draft
      ? { resolution: "480p", draft: true }
      : choices.resolutions.includes(resolution)
        ? { resolution }
        : {}),
    ...(choices.durations.includes(Number(duration))
      ? { duration: Number(duration) }
      : choices.auto && duration === "auto"
        ? { duration: "auto" }
        : {}),
    ...(references.length ? { references } : {}),
    ...(options.mediaMode && { mode: options.mediaMode }),
    ...(kind === "video" &&
      (["reference-to-video", "video-extend", "video-to-video"].includes(choices.mode) ||
        options.refs?.some((id) => kindOfRef(id) === "audio")) && { mode: choices.mode }),
    ...(m?.audio && typeof audio === "boolean" && { audio }),
    ...(m?.qualities?.includes(quality) && { quality }),
    ...(size && (m?.sizes || m?.qualities) && { size }),
    ...(m?.backgrounds?.includes(background) && { background }),
    ...((m?.formats?.includes(format) ||
      ((options.mediaMode === "upscale" || (masked && m?.maskHold)) && format)) && { format }),
    ...(negativePrompt &&
      m?.negativePrompt &&
      !(m.model === "veo-3.1" && choices.mode === "reference-to-video") && { negativePrompt }),
    ...(options.thinkingLevel &&
      (m?.thinkingLevels?.includes(options.thinkingLevel) || (masked && m?.maskHold)) && {
        thinkingLevel: options.thinkingLevel,
      }),
    ...(m?.multiShots && typeof options.multiShots === "boolean" && { multiShots: options.multiShots }),
    ...(m?.thinking && typeof options.thinking === "boolean" && { thinking: options.thinking }),
    ...(m?.watermark && typeof options.watermark === "boolean" && { watermark: options.watermark }),
    ...(m?.returnLastFrame &&
      typeof options.returnLastFrame === "boolean" && { returnLastFrame: options.returnLastFrame }),
    ...(choices.mode === "reference-to-video" &&
      m?.taskTypes?.includes(options.taskType) && { taskType: options.taskType }),
    ...(choices.mode === "reference-to-video" &&
      m?.speeds?.includes(options.speed) && { speed: options.speed }),
    ...(Number.isInteger(seed) && (m?.seed || (masked && m?.maskHold)) && { seed }),
    ...(typeof promptExpansion === "boolean" && m?.promptExpansion && { promptExpansion }),
  };
}
