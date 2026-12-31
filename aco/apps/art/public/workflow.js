import { projectLogo } from "./kitData.js";
import { proposalRoute, proposalReferences } from "./agentMedia.js";
import { parseReply, toolNames } from "./creative.js";
import { stageFor, stageGuide } from "./rounds.js";
import { reviewContext } from "./metrics.js";
import { recipeFor, matchRecipe, skillPrompt } from "./recipes.js";

export const inThread = (m, chat) => (m.conversation ?? "default") === chat;
export const pending = (m) => ["submitting", "pending", "paused"].includes(m.job?.state);

// Only the approved source data enters a revision request. Text temporarily
// typed into the demo and any other conversation stay out of the prompt.
function revisionFor(parent, page) {
  if (!Number.isInteger(page) || !parent) return;
  const proto = parseReply(parent.text).prototype;
  if (!proto?.pages[page - 1]) return;
  const revision = {
    title: proto.title,
    accent: proto.accent,
    background: proto.background,
    page,
    pages: proto.pages.map((p) => ({ ...p, links: p.links.map((l) => [l.name, l.to]) })),
  };
  if (JSON.stringify(revision).length > 4100) {
    revision.pages = revision.pages.map((p, i) =>
      i + 1 === page
        ? p
        : {
            title: p.title.slice(0, 36),
            links: p.links.map((link) => link[1]),
          },
    );
  }
  return revision;
}

export function planFor(d, messages, chat) {
  const previous = messages.findLast(
    (m) => inThread(m, chat) && m.role === "assistant" && m.job?.state === "completed",
  );
  const continuation =
    (!!d.answerTo && messages.some((m) => m.id === d.answerTo && inThread(m, chat))) ||
    /^(改成|换成|继续|沿用|那就|按这个|保持|把这|将这|再做|只改|只把|第二版)|上一[版张]|其他不变|保留原版|换个颜色|修改这/.test(
      d.prompt,
    );
  if (continuation && !d.refs.length && !d.ignoreRef) {
    const prior = previous?.job?.kind === "image" && previous.result;
    const refs = prior ? [prior] : previous?.refs;
    if (refs?.length) d.refs = [...refs];
  }
  const explicit = recipeFor(d.skill?.id);
  const parent = messages.findLast(
    (m) =>
      inThread(m, chat) &&
      m.job?.kind === "chat" &&
      m.job.state === "completed" &&
      (!d.answerTo || m.id === d.answerTo),
  );
  const inherited = continuation && recipeFor(parent?.job?.recipe);
  const roles = parent?.job?.roles;
  if (
    continuation &&
    roles?.length &&
    !d.skill?.roles &&
    roles.length === d.refs.length &&
    d.refs.every((id, i) => parent.refs[i] === id)
  ) {
    const captions = { start: "首帧图片", end: "最终定格画面", image: "参考图片", video: "参考视频" };
    d.skill = { ...d.skill, roles: [...roles], names: roles.map((role) => captions[role]) };
  }
  const matched = matchRecipe(d.prompt);
  const plus = d.authoring === "plus";
  const deck =
    plus &&
    (/演示文稿|幻灯片|路演|ppt[x]?|slides?\b|pitch deck|presentation/i.test(d.prompt) ||
      (continuation && parent?.job?.deckPages && !matched));
  if (deck) {
    const base = continuation && parent && parseReply(parent.text).deck;
    return {
      label: "Agent Plus · 演示文稿",
      stage: "create",
      context: {
        title: "演示文稿",
        stage: "create",
        output: "editable-presentation",
        format:
          'When a presentation is requested, return a short summary and ONE line DECK|{"title":"deck title","accent":"#195D48","pages":[{"title":"cover title","label":"optional eyebrow","points":["short subtitle"]},{"title":"single takeaway","points":["one specific point","one example"]}]}. Write all copy in the user’s language. Respect the requested number, up to 16 real slides. Use 1–4 short points per slide, at most 90 characters each and only one subtitle on the cover. Limit titles to 48 characters. Use supplied facts only. No media actions or markup. The app renders an editable presentation locally. Never claim to have exported, sent or published it.',
        ...(base && JSON.stringify(base).length < 4600 && { revision: base }),
      },
    };
  }
  const website = plus && /网页|网站|官网|落地页|landing page|web\s?(?:page|site)|交互原型/i.test(d.prompt);
  const skill = website
    ? recipeFor("web-product")
    : explicit || (!d.personal && ((d.answerTo && inherited) || matched || inherited));
  const stage = website ? "prototype" : stageFor(skill ?? {}, d, !!continuation);
  const revision = stage === "prototype" && d.answerTo ? revisionFor(parent, d.prototypePage) : undefined;
  const record = skill?.id === "review" && stage === "lock";
  const step = record
    ? "只记录下一轮试验选择，不触发任何创作任务。"
    : revision
      ? stageGuide(stage) +
        " 以 revision 为当前版本，按页码修改，未涉及的页面保持原样，返回完整的 SCREENSET。"
      : stageGuide(stage);
  if (!skill) return { label: d.personal, ...(step && { stage, context: { stage, step, revision } }) };
  const variant = skill === explicit && explicit?.variants[d.skill.variant];
  const prompt = variant ? skillPrompt(explicit, d.skill.variant, d.prompt, "") : d.prompt;
  return {
    id: skill.id,
    stage,
    prompt,
    label: skill.title + (variant ? " · " + variant.name : ""),
    context: {
      title: skill.title,
      stage,
      ...(step && { step, revision }),
      ...(d.guide && { selectedDirection: d.guide.slice(0, 1000) }),
      ...(d.skill?.names && { referenceRoles: d.skill.names }),
      ...(skill.timeline && { timeline: true }),
      ...(skill.id === "review" && reviewContext(d.prompt, messages, parent, !!continuation, record)),
      ...(skill.id === "skill-creator" && {
        createSkill: true,
        format:
          'Design a reusable personal skill, not the deliverable it describes. Work in the user’s language. First clarify missing requirements using at most three QUESTION lines about deliverables, how to handle missing facts, and reusable style. After answers, a skip or a complete brief, present a reviewable draft as exactly one SKILLFILE|{"title":"short name","description":"one sentence","prompt":"reusable instructions, at most 3000 characters","example":"one short fictitious test case"} line. Leave variables open, include the requested constraints, and never claim a skill was saved, published or executed. Do not emit media or layout actions.',
      }),
      ...(skill.web && {
        viewport: "web",
        layoutHint:
          "网页原型：把各段标题和内容写在 items，将导航和主动作写在 links 里，保证每个页面都可到达并能返回。",
      }),
      ...(skill.animatic && {
        film: skill.id,
        format:
          'For a local silent code film give numeric SHOT times and exactly one MOTION|{"title":"short exact brand or title","background":"#182230","accent":"#ef722f","surface":"#fff7e0","ratio":"16:9","form":"box","detail":"short face text"} line. Choose form box, cylinder, bottle, sphere or panel, ratio 16:9, 9:16 or 1:1. Preserve requested visible lettering and colors. Omit generated media actions.',
      }),
      output: skill.output,
      ...(variant && { template: variant.name }),
      ...(!variant && !["lock", "handoff", "prototype"].includes(stage) && { guide: skill.instruction }),
      ...(continuation && { continueProject: true }),
      ...(d.refs.length && { references: d.refs.length }),
    },
  };
}

export function deliveryHints(message) {
  const { actions, next } = parseReply(message.text);
  if (next.length || !actions.some((a) => a.kind === "image")) return next;
  if (message.job?.recipe === "identity")
    return ["用这个标志做一个门头效果图", "保留标志形状，尝试一套新配色"];
  if (message.job?.recipe === "launch")
    return ["沿用现有设计，延展一张横版门店海报", "给这张图写三镜头视频分镜，仅文字"];
  return ["保留主体和构图，换一套配色", "沿用这张图的风格，做一张横版延展"];
}

export function proposalFor(m, index, list, caps, tool = "", doc) {
  const { actions, shared } = parseReply(m.text);
  const item = actions[index];
  if (!item || !["image", "video"].includes(item.kind)) return;
  const linked = list.filter((r) => inThread(r, m.conversation ?? "default") && r.job?.source === m.id);
  const current = linked.findLast((r) => r.job.index === index);
  const anchor = !item.choice && !recipeFor(m.job?.recipe)?.explore && (m.shared ?? shared) && index > 0;
  const base = anchor && linked.findLast((r) => r.job.index === 0 && r.job.kind === "image" && r.result);
  const { refs, firstOnly } = proposalReferences(m, item, base, caps);
  const missingStart = item.kind === "video" && m.job?.endOnly && !base;
  const brand = m.job?.skipProjectBrand ? { skipProjectBrand: true } : {};
  const logo = projectLogo(doc, { kind: item.kind, refs, ...brand });
  const references = logo ? [...refs, logo] : refs;
  const { choices: opts, mediaModel, pinned } = proposalRoute(item, m.job, caps, tool, references);
  const limit = opts.maxReferences;
  const unavailable = !!(pinned && !opts.model);
  const clip = !unavailable && references.length > limit;
  const ratio = opts.ratios.includes(item.ratio) ? item.ratio : "";
  const model =
    item.kind === "video" ? opts.model?.model : opts.model ? opts.model.id : toolNames[tool] || "跟随 ACO";
  return {
    draft: {
      kind: item.kind,
      prompt: item.prompt,
      ratio,
      refs: mediaModel ? refs : refs.slice(0, limit || (item.kind === "video" ? 2 : 3)),
      ...brand,
      ...(mediaModel && { mediaModel }),
      source: m.id,
      index,
      tool,
    },
    model: mediaModel || model || "检查设置",
    pinned,
    unavailable,
    references,
    clip,
    missingStart,
    firstOnly,
    current,
    wait: anchor && !base,
    ratio: ratio || (["image-to-video", "first-last-frame"].includes(opts.mode) ? "跟随首帧" : "自动比例"),
    allowed: !missingStart && opts.allowed && !clip && (!anchor || !!base),
  };
}
