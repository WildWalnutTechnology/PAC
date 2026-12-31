import { parseReply } from "./creative.js";
import { recipeFor } from "./recipes.js";
import { experimentOptions, reviewInput } from "./metrics.js";

// The owner of a follow-up is always looked up in this conversation. A model
// can annotate alternatives, but never supplies IDs or approves a render.
export function roundFor(list) {
  const last = list.at(-1);
  if (!last || last.job?.state !== "completed" || last.role !== "assistant") return;
  const source = last.job.kind === "chat" ? last : list.find((m) => m.id === last.job.source);
  if (source?.job?.kind !== "chat" || source.job.state !== "completed") return;
  const skill = recipeFor(source.job.recipe);
  const { actions, questions, prototype, discovery } = parseReply(source.text);
  if (questions.length || prototype || discovery) return;
  const images = actions.flatMap((a, i) => {
    if (a.kind !== "image") return [];
    const ready = list.findLast(
      (m) =>
        m.job?.source === source.id &&
        m.job.index === i &&
        m.job.kind === "image" &&
        m.job.state === "completed" &&
        m.result,
    );
    return [
      {
        image: ready?.result,
        label: a.label || "方向 " + (i + 1),
        reason: a.choice?.reason || a.prompt.slice(0, 68),
        recommended: a.choice?.recommended,
        prompt: a.prompt,
      },
    ];
  });
  const name = source.job.recipe;
  const common = { source, images };
  if (name === "review") {
    if (source.job.stage === "lock" || actions.length) return;
    const data = reviewInput(list, source);
    const options = data && experimentOptions(data);
    if (options)
      return {
        ...common,
        type: "experiment",
        text: "下一轮只验证哪一项？本轮仅记录选择，不生成新广告。",
        options,
      };
    return;
  }
  if (
    images.length > 1 &&
    (skill?.explore || actions.some((a) => a.choice)) &&
    source.job.stage !== "validate"
  ) {
    return {
      ...common,
      type: "choose",
      text: "选哪个方向继续" + (name === "app-direction" ? "做核心页面验证" : "深化设计") + "？",
      options: images.map((i) => i.label),
      target: skill?.explore?.nextSkill,
    };
  }
  if ((skill?.review || source.job.stage === "validate") && images.length && images.every((i) => i.image)) {
    return {
      ...common,
      type: "review",
      text: "核心页面验证结果怎么处理？",
      options: ["确认并锁定视觉体系", "补齐页面状态", "修改其中一张", "调整页面字段和文案"],
    };
  }
  if (source.job.stage === "lock" && !actions.length) {
    return {
      ...common,
      type: "extend",
      text: "视觉体系已确认，接下来做什么？",
      options: ["延展页面与组件", "补齐剩余状态", "做设计交接包", "尝试深色模式"],
    };
  }
  if (source.job.stage === "handoff" && !actions.length) {
    return {
      ...common,
      type: "attachments",
      text: "交接包还需要哪些附加内容？",
      multi: true,
      options: ["实现速查表", "设计变量", "可点击 HTML 原型", "补齐缺失的状态图"],
    };
  }
}

export function nextRound(round, picks, skip = false) {
  const { source, images, type, target } = round;
  const i = Array.from(picks)[0];
  const change = {
    answerTo: source.id,
    refs: source.refs ?? [],
    stage: "continue",
    skill: { id: source.job.recipe },
  };
  if (type === "experiment") return { ...change, stage: "lock", refs: [], ignoreRef: true };
  if (skip) return change;
  if (type === "choose" && images[i]) {
    const selected = images[i];
    change.stage = target === "app-pages" ? "validate" : "continue";
    if (target) change.skill = { id: target };
    change.guide = "已选择 " + selected.label + "。沿用该方案：" + selected.prompt.slice(0, 850);
    if (selected.image) change.refs = [selected.image];
  }
  if (type === "review") {
    change.refs = images.map((v) => v.image).filter(Boolean);
    if (i === 0) change.stage = "lock";
    if (i === 1) change.skill = { id: "app-states" };
    if (i === 2 || i === 3) change.stage = "revise";
  }
  if (type === "extend") {
    change.skill = { id: ["app-components", "app-states", "app-pages", "app-pages"][i] ?? "app-pages" };
    change.stage = i === 2 ? "handoff" : "continue";
  }
  if (type === "attachments") {
    change.stage = picks.has(2) ? "prototype" : "continue";
    if (picks.has(3)) change.skill = { id: "app-states" };
  }
  return change;
}

// A multi-board run can add more than ten receipt messages before the
// next question. Keep the actual brief and approved decisions separately.
export function designMemory(thread, stage) {
  if (!stage || stage === "create" || stage === "inspiration") return;
  const turns = thread.filter((row) => row.job?.kind === "chat" && row.job.state === "completed");
  if (!turns.length) return;
  const first = turns.findLastIndex(
    (m) =>
      m.job.stage === "create" ||
      m.job.stage === "inspiration" ||
      (m.job.stage === "directions" && !m.job.guide),
  );
  const work = turns.slice(Math.max(0, first));
  const choice = work.findLast((m) => m.job.guide && m.job.stage !== "directions");
  const approved = work.findLast((m) => m.job.stage === "lock");
  const latest = work.at(-1);
  const skillDraft = latest?.job.recipe === "skill-creator" && parseReply(latest.text).skillDraft;
  return {
    brief: work[0].job.prompt.slice(0, 720),
    ...(skillDraft && { draft: skillDraft.prompt }),
    ...(choice && { direction: choice.job.guide.slice(0, 860) }),
    ...(approved && { approved: parseReply(approved.text).text.slice(0, 920) }),
  };
}

export function stageFor(skill, d, continued) {
  if (skill?.id === "skill-creator") return continued ? "continue" : "create";
  if (d.stage) return d.stage;
  if (
    /(?:HTML|可点|交互|可点击).{0,8}原型|原型.{0,5}HTML/i.test(d.prompt) ||
    (skill.web && /可点击|可操作|交互演示|HTML|做成网页|做成网站/i.test(d.prompt))
  )
    return "prototype";
  if (/交接包|开发交接|设计交付说明/.test(d.prompt)) return "handoff";
  if (continued) return "continue";
  if (
    skill.explore &&
    !/只要文字|只写文字|只给文字|文字方案|先问|不出图|不生成|不用参考|直接生成|无需参考|只做一张|只要一张|只给一版/.test(
      d.prompt,
    )
  )
    return d.refs.length ? "directions" : "inspiration";
  return "create";
}

export function stageGuide(stage) {
  return {
    inspiration:
      "用户在探索视觉方向。先用一行 DISCOVER 关键词让用户选风格参考，等选择后再做图。不要同时出图。",
    directions:
      "参考图已选取或已跳过，不再找图、不再询问，先做三个独立方向，用三个 IMAGE 配 LABEL 和 OPTION，等待用户选择。每个方向保持相同的业务内容。不得使用 REFERENCE。",
    validate:
      "用户已选定上一轮方向。保持该方向的字体、色彩、间距、图标、页面数据，直接提供三张相互协调的独立验证板。已有参考，不要再选方向。",
    lock: "用户已经批准方案。只用文字整理已锁定的视觉规范、导航、关键尺寸、交互和仍未验证的项目。不要出图或再提问，应用会提供下一步操作。",
    revise: "询问要修改的板及修改内容。只改指定内容，其他版保留。",
    handoff:
      "整理可交给开发的文档，列出页面、组件、设计变量、交互、状态、验收与明确的缺口。不要发起媒体任务，应用会提供交接包下载和后续选项。",
    prototype:
      "按已确认的视觉与内容，用一行 SCREENSET 返回可点击原型，至少三页，每页有去向及返回路径。严禁输出可执行代码。",
  }[stage];
}
