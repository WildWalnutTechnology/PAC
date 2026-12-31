import { $, $$, isAudio, button, esc, icon, isVideo, mediaURL, storage, thumb } from "./common.js";
import { refDescription } from "./mediaModels.js";
import { mediaQuote } from "./quotes.js";
import { referenceCount } from "./kitData.js";
import { parseReply } from "./creative.js";
import { pending, proposalFor, deliveryHints } from "./workflow.js";
import { recipeFor } from "./recipes.js";
import { artifactCards } from "./artifacts.js";
import { prose } from "./prose.js";
import { questionsFor } from "./questions.js";

const stateText = {
  submitting: "等待任务回执，请勿重复提交。",
  pending: "生成中…",
  stopped: "已停止",
  paused: "已暂停查询",
  failed: "生成未完成",
};
const symbols = { chat: "CircleUserRound", image: "Image", video: "Video" };
function trace(m, parsed) {
  const { job, agent, skill, refs } = m;
  if (!job) return "";
  const running = job.state === "pending" || job.state === "submitting";
  const finished = job.endedAt && job.startedAt && job.endedAt >= job.startedAt;
  const duration = finished ? Math.round((job.endedAt - job.startedAt) / 1000) : 0;
  const label = running
    ? job.kind === "chat"
      ? "输出中…"
      : "生成中…"
    : finished
      ? "运行耗时 " + duration + " 秒"
      : "任务详情";
  const steps = [
    skill && "已载入技能 · " + skill,
    {
      inspiration: "整理风格检索词",
      directions: "对比视觉方向",
      validate: "验证核心页面",
      lock: "整理已确认的规范",
      handoff: "整理设计交接",
      prototype: "组织可点击页面",
    }[job.stage],
    parsed.skillDraft && "已整理个人技能草稿",
    parsed.discovery && "检索本地作品和画布",
    parsed.palette && "整理可编辑配色",
    parsed.shots?.length && "编排 " + parsed.shots.length + " 个镜头",
    refs?.length && (job.kind === "chat" ? "已整理参考信息" : "所选参考素材") + " · " + refDescription(refs),
    (agent || "PAC Art") +
      " · " +
      (job.kind === "chat" ? "设计对话" : job.kind === "image" ? "图片生成" : "视频生成"),
    job.state === "completed" &&
      (parsed.questions?.length
        ? "等待补充 " + parsed.questions.length + " 个问题"
        : parsed.actions?.length
          ? "已准备 " + parsed.actions.length + " 项操作"
          : m.result
            ? "已接收媒体文件"
            : "已收到回复"),
    job.state !== "completed" && !running && stateText[job.state],
  ].filter(Boolean);
  return (
    '<details class="activity" data-trace="' +
    m.id +
    '"><summary>' +
    icon(running ? "Loader" : "Clock3", 14) +
    label +
    icon("ChevronRight", 13) +
    "</summary>" +
    "<div>" +
    steps.map((t) => "<span>" + esc(t) + "</span>").join("") +
    "</div></details>"
  );
}

function description(text, id, index) {
  const full = "<p>" + esc(text) + "</p>";
  if (text.length <= 100) return full;
  const preview = Array.from(text).slice(0, 72).join("").trimEnd();
  return (
    '<details class="prompt-detail" data-trace="prompt:' +
    id +
    ":" +
    index +
    '">' +
    "<summary><span>" +
    esc(preview) +
    "…</span><small><i>查看完整描述</i><i>收起描述</i>" +
    icon("ChevronDown", 13) +
    "</small></summary>" +
    full +
    "</details>"
  );
}

function proposal(a, i, m, list, state) {
  const key = 'data-id="' + m.id + '" data-index="' + i + '"';
  if (a.kind === "layout" || a.kind === "edit") {
    const edit = a.kind === "edit";
    return (
      '<div class="proposal"><p>' +
      (edit ? "调整 " + a.edits.length + " 个选中图层" : "可编辑版式 · " + a.nodes.length + " 个图层") +
      "</p>" +
      button("proposal", edit ? "Pencil" : "Layers", edit ? "查看修改" : "放入画布", "secondary", true, key) +
      "</div>"
    );
  }
  const p = proposalFor(m, i, list, state.caps, storage.get("image-tool", ""), state.doc);
  const { current, wait, clip, ratio, model, references, missingStart } = p;
  const busy = current && pending(current);
  const cost = p.allowed && mediaQuote(p.draft, state.caps, referenceCount(state.doc, p.draft));
  const mismatch = p.pinned && !p.allowed && !clip && !missingStart && !wait;
  const ready = current?.job.state === "completed";
  const kind = a.kind === "image" ? "图片" : "视频";
  const call = ready ? "再次生成" : busy ? "已提交" : wait ? "等待首张图" : "确认生成" + kind;
  const ref = references.length
    ? '<div class="proposal-refs">' +
      references
        .map((id) =>
          isVideo(id) ? thumb(id, "将引用的视频") : '<img alt="将引用的图片" src="' + mediaURL(id) + '">',
        )
        .join("") +
      "</div>"
    : "";
  return (
    '<div class="proposal" data-card="' +
    m.id +
    "-" +
    i +
    '"><strong>' +
    icon(symbols[a.kind], 16) +
    esc(a.label || kind) +
    " · " +
    esc(ratio) +
    "</strong><small>" +
    (p.pinned ? "@ " : "") +
    esc(model) +
    (cost ? " · " + esc(cost.label) : "") +
    "</small>" +
    description(a.prompt, m.id, i) +
    ref +
    (p.firstOnly ? "<small>只将第一张图片用作首帧。其他素材保留在对话中。</small>" : "") +
    (p.unavailable
      ? "<small>指定的模型已不可用，请在调整参数中重新选择。</small>"
      : mismatch
        ? "<small>指定的模型不支持这些素材，请先调整参数。</small>"
        : missingStart
          ? "<small>已有最终画面，请补充首帧再制作。</small>"
          : wait
            ? "<small>首张图完成后，会将它作为共同参考。</small>"
            : clip
              ? "<small>参考图超出模型上限，请先调整。原始参考仍在对话中。</small>"
              : "<small>生成会使用账户额度</small>") +
    '<div class="proposal-buttons">' +
    button("proposal", "Settings2", "调整参数", "secondary", true, key) +
    button(
      "produce",
      ready ? "RotateCcw" : "ArrowUpRight",
      call,
      "primary",
      true,
      key + (busy || wait || clip || missingStart || mismatch || state.sending ? " disabled" : ""),
    ) +
    "</div></div>"
  );
}

function outputSequence(m, list) {
  const parent = m.job?.source && list.find((other) => other.id === m.job.source);
  if (!parent || !m.result || m !== list.at(-1)) return "";
  const { actions } = parseReply(parent.text);
  const outputs = actions
    .map((a, i) => ({ ...a, index: i }))
    .filter((a) => a.kind === "image" || a.kind === "video");
  const done = outputs.filter((a) =>
    list.some((row) => row.job?.source === parent.id && row.job.index === a.index && row.result),
  );
  const nextOutput = outputs.find(
    (a) =>
      !done.includes(a) &&
      !list.some((row) => row.job?.source === parent.id && row.job.index === a.index && pending(row)),
  );
  const key = 'data-id="' + parent.id + '"';
  if (nextOutput) {
    return (
      '<div class="delivery">' +
      done.length +
      " / " +
      outputs.length +
      " 项已完成" +
      button(
        "next-output",
        "ArrowUpRight",
        "查看下一项 · " + (nextOutput.label || nextOutput.ratio),
        "continue-design",
        true,
        key + ' data-index="' + nextOutput.index + '"',
      ) +
      "</div>"
    );
  }
  if (done.length !== outputs.length) return "";
  const complete =
    done.length > 1
      ? '<div class="delivery"><strong>已完成 ' +
        done.length +
        " 项设计</strong>" +
        done
          .map(
            (a) =>
              "<p>" +
              esc(a.label || (a.kind === "video" ? "视频" : "图片") + " " + (a.index + 1)) +
              " · " +
              esc(a.ratio) +
              "</p>",
          )
          .join("") +
        "</div>"
      : "";
  return (
    complete +
    deliveryHints(parent)
      .map((label, i) =>
        button(
          "continue-design",
          "ArrowUpRight",
          label,
          "continue-design",
          true,
          key + ' data-index="' + i + '"',
        ),
      )
      .join("")
  );
}

function message(m, list, state) {
  const { job, refs, result } = m;
  const key = 'data-id="' + m.id + '"';
  if (m.role === "user")
    return (
      '<div class="user-message"><span>' +
      (m.skill ? '<b class="used-skill">' + icon("ScrollText", 14) + esc(m.skill) + "</b> " : "") +
      (refs?.length > 6
        ? '<button data-act="sent-references" class="sent-group" ' +
          key +
          ' title="' +
          esc(refDescription(refs)) +
          '">' +
          refs
            .slice(0, 3)
            .map((id) => thumb(id, ""))
            .join("") +
          "<span>" +
          refs.length +
          " 份参考素材</span>" +
          icon("ChevronRight", 12) +
          "</button> "
        : (refs || [])
            .map(
              (id) =>
                '<button data-act="asset" class="sent-ref" data-id="' +
                id +
                '">' +
                thumb(id) +
                esc(
                  state.doc.nodes.find((n) => n.asset === id)?.name ||
                    (isAudio(id) ? "参考音频" : isVideo(id) ? "参考视频" : "参考图"),
                ) +
                "</button> ",
            )
            .join("")) +
      esc(m.text) +
      "</span></div>"
    );
  const parsed = job?.kind === "chat" ? parseReply(m.text) : { text: m.text, actions: [], next: [] };
  const active = job?.state === "pending" || job?.state === "submitting";
  const status =
    job && job.state !== "completed"
      ? '<div class="job-state"><span>' +
        esc(
          job.error ||
            (job.state === "pending" && job.kind === "chat" ? "正在整理设计方案…" : stateText[job.state]),
        ) +
        "</span>" +
        (job.state === "pending"
          ? button("stop", "SquareStop", job.kind === "chat" ? "停止" : "暂停查询", "", false, key)
          : "") +
        (job.state === "paused" ? button("resume", "RefreshCw", "继续查询", "", true, key) : "") +
        "</div>"
      : "";
  const media = result
    ? '<button class="result" data-act="locate" ' +
      key +
      ">" +
      (isVideo(result)
        ? '<video playsinline preload="metadata" muted src="' + mediaURL(result) + '"></video>' + icon("Play")
        : '<img alt="生成结果" src="' + mediaURL(result) + '">') +
      "</button>"
    : "";
  const set =
    parsed.actions[0]?.kind === "image" &&
    parsed.actions.slice(1).some((a) => a.kind === "image" || a.kind === "video");
  const share =
    set && !recipeFor(job?.recipe)?.explore && !parsed.actions.some((a) => a.choice)
      ? '<label class="share-first"><input type="checkbox" data-shared="' +
        m.id +
        '" ' +
        ((m.shared ?? parsed.shared) ? "checked" : "") +
        ">将首张图用于后续方案，统一视觉风格</label>"
      : "";
  const next =
    m === list.at(-1)
      ? parsed.next
          .map((text, i) =>
            button(
              "continue-design",
              "ArrowUpRight",
              text,
              "continue-design",
              true,
              key + ' data-index="' + i + '"',
            ),
          )
          .join("")
      : "";
  return (
    '<article class="assistant-message">' +
    trace(m, parsed) +
    (job?.kind !== "chat"
      ? "<header>" +
        icon(symbols[job?.kind] || "Sparkles", 15) +
        esc(m.agent || "PAC Art") +
        (job?.kind === "video" ? " 视频生成" : " 图片生成") +
        "</header>"
      : "") +
    status +
    (parsed.text ? prose(parsed.text) : "") +
    artifactCards(m, parsed, list) +
    media +
    share +
    parsed.actions.map((a, i) => proposal(a, i, m, list, state)).join("") +
    next +
    outputSequence(m, list) +
    (active
      ? ""
      : "<footer>" +
        (result && job?.canFinalize
          ? button("finish-draft", "ImageUpscale", "草稿转高清", "", true, key)
          : "") +
        (result && job && job.kind !== "chat"
          ? button("generation-details", "List", "生成详情", "", false, key)
          : "") +
        (job ? button("retry", "RotateCcw", "复用描述", "", false, key) : "") +
        (job?.kind === "chat" && job.state === "completed"
          ? button("thread-skill", "Bookmark", "将对话保存为技能", "", false, key)
          : "") +
        (m.text ? button("copy-reply", "Copy", "复制回复", "", false, key) : "") +
        (result ? button("locate", "Focus", "定位到画布", "", false, key) : "") +
        (result
          ? button("use-result", "AtSign", isVideo(result) ? "引用视频" : "引用图片", "", true, key)
          : "") +
        (result && !isVideo(result) ? button("edit-result", "PencilLine", "继续修改", "", true, key) : "") +
        "</footer>") +
    "</article>"
  );
}

export function refreshConversation(state, list, bottom, empty) {
  const el = $("#messages");
  const studio = $("#studio");
  const scroll = el.scrollTop;
  const nearEnd = el.scrollHeight - scroll - el.clientHeight < 80;
  if (state.doc.nodes.length && !state.maximized) state.focus = false;
  studio.dataset.focus = String(!!(state.focus && state.panel === "chat"));
  $("#chat header strong").textContent = list.length ? "设计对话" : "新对话";
  $("#thread-title").textContent = state.doc.title;
  const expand = $('[data-act="focus-chat"]');
  const label = state.focus ? "还原对话区" : "最大化对话区";
  expand.title = label;
  expand.setAttribute("aria-label", label);
  expand.innerHTML = icon(state.focus ? "Minimize" : "Maximize", 16);
  const save = $("#save");
  const alert = $("#save-alert");
  if (state.focus && state.panel === "chat") $("#chat").append(alert);
  else $("#stage").append(alert);
  if (!$("#chat").hidden) $("#thread-title").after(save);
  else $(".studio-logo").append(save);
  const open = new Set($$("details[open]", el).map((d) => d.dataset.trace));
  el.innerHTML = list.length ? list.map((m) => message(m, list, state)).join("") : empty;
  for (const row of $$("details", el)) row.open = open.has(row.dataset.trace);
  questionsFor(state, list);
  state.sources?.refresh();
  state.canvas?.showPending?.();
  el.scrollTop = bottom || nearEnd ? el.scrollHeight : scroll;
}
