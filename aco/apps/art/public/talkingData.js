import { compatibleReferences, videoMode, videoTiming } from "./mediaModels.js";

// A speech prompt needs generated sound. An audio recording instead needs a
// compatible image + audio pair. The two sets overlap but are not identical.
export function speakerModels(caps, recording) {
  return (caps?.videoModels ?? []).filter((m) => {
    if (!recording) return m.audio && m.modes.includes("image-to-video");
    if (!m.maxReferenceAudios) return false;
    if (m.model === "wan2.6-video") return m.modes.includes("image-to-video");
    return m.maxReferenceImages > 0 && m.modes.includes("reference-to-video");
  });
}

export const canSpeak = (caps) => !!(speakerModels(caps, false).length || speakerModels(caps, true).length);

export function speechDraft(model, refs, seconds) {
  return {
    kind: "video",
    mediaModel: model.model,
    refs,
    duration: String(seconds || ""),
    frameInput: refs.length > 1 && model.model !== "wan2.6-video" ? "references" : "frames",
    ...(model.audio && { audio: true }),
    skipProjectBrand: true,
  };
}

// Round up instead of trimming a recording to the model's default length.
export function speechTiming(model, recording, length, choice) {
  const draft = speechDraft(model, recording ? ["frame.png", "voice.wav"] : ["frame.png"], choice);
  const t = videoTiming(draft, model, videoMode(draft, model));
  const durations = t.durations.filter((s) => s >= length - 0.01);
  const seconds = durations.includes(Number(choice))
    ? Number(choice)
    : length > 0
      ? durations[0]
      : durations.includes(t.value)
        ? t.value
        : durations[0];
  return { durations, seconds };
}

export function speakingVideo(caps, id, refs, seconds, settings) {
  const recorded = refs.length === 2;
  const model = speakerModels(caps, recorded).find((m) => m.model === id);
  if (!model) throw Error("口播模型已变更，请刷新后再选。");
  const draft = speechDraft(model, refs, seconds);
  if (!compatibleReferences(draft, caps) || !videoTiming(draft, model).durations.includes(seconds))
    throw Error("当前模型不支持这组素材或时长。");
  const { duet, script, reply, voice, expression, head, intensity } = settings;
  if (!recorded && (!script.trim() || (duet && !reply.trim()))) throw Error("请填写每位说话人的台词。");
  const prompt = [
    "参考图片中的人物和布景，保持脸部、服饰和镜头位置一致。只保留清晰的人声，不加配乐、音效、字幕或画面文字。",
    recorded
      ? "以参考录音为准，按原声的发音、停顿和节奏同步嘴部动作。" +
        (duet ? "第一位说话人对应画面左侧，第二位对应右侧。两人轮流说话，倾听时闭口。" : "")
      : duet
        ? "两人用各自的声线依次说完以下台词，倾听时闭口。\n左侧人物说「" +
          script.trim() +
          "」\n右侧人物回答「" +
          reply.trim() +
          "」"
        : "画面中的人物说「" + script.trim() + "」",
    (recorded ? "" : "语气" + voice + "。") +
      "口型幅度约为自然发音的 " +
      intensity +
      "%，头部动作" +
      head +
      "，表情" +
      expression +
      "。",
  ].join("\n");
  if (prompt.length > 4000) throw Error("台词过长，请拆成几段。");
  return { ...draft, prompt };
}
