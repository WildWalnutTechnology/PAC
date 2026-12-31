import { activeBrand, brandMediaPrompt, projectLogo } from "./projectBrand.js";
import { routingContext } from "./agentMedia.js";
import { markedPrompt } from "./markData.js";
import { generationInfo, withCamera } from "./generationData.js";
import { referenceReview } from "./referenceOrder.js";
import { mediaInputs, patchGuide } from "./mediaInputs.js";
import {
  optionalPrompt,
  batchCounts,
  modelLimit,
  refDescription,
  maskStyle,
  activeMedia,
} from "./mediaModels.js";
import { mediaQuote } from "./quotes.js";
import { renderOutput, validOutput } from "./output.js";
import { personalContext, rememberRequest } from "./personal.js";
import { api, ask, toast } from "./common.js";
import { planFor, inThread } from "./workflow.js";
import { paletteNodes, prototypeNodes, prototypeFor } from "./artifacts.js";
import { reportNodes, reportFor } from "./report.js";
import { parseReply, renderRequest, toolNames } from "./creative.js";
import { assetNode, composite, sampleReference, upload } from "./render.js";
import { briefContext, createProject, makeMessage } from "./session.js";
import { compose, findAgent, newDraft, settings, sourceLabel } from "./composer.js";
import { renderMessages, setPanel } from "./studio.js";

export const gateway = "~pac/art";
const reasons = {
  outcome_unknown: "结果未知，可能已扣费。请先核实任务状态，再考虑是否重试。",
  agent_failed: "Agent 未返回方案，请检查登录状态、模型和额度。",
  agent_unavailable: "Agent 或模型已不可用，请刷新连接设置。",
  media_unavailable: "当前媒体生成服务不可用，请检查 ACO 设置。",
  budget_exceeded: "本次生成超过预算，请检查额度。",
  busy: "当前任务较多，请稍后再试。",
};
const jobURL = (m) => gateway + "/" + encodeURIComponent(m.job.id);

export function createJobs(state, openProject, refresh) {
  const timers = new Map();
  function clear(m) {
    clearTimeout(timers.get(m.id));
    timers.delete(m.id);
  }
  function update(m, changes) {
    if (["failed", "stopped", "completed"].includes(changes.state)) m.job.endedAt = Date.now();
    Object.assign(m.job, changes);
    state.session.mark();
    renderMessages(state);
    if (m.job.kind === "chat") compose(state);
  }
  function schedule(m, ms = 50) {
    clear(m);
    const doc = state.doc;
    const current = () => state.doc === doc && doc.messages.includes(m) && m.job.state === "pending";
    const onPage = () => !m.pageId || m.pageId === doc.pageId;
    const target = () => (onPage() ? doc : doc.pages.find((p) => p.id === m.pageId));
    const run = async () => {
      if (!current()) return;
      const { kind } = m.job;
      try {
        const result = await api(jobURL(m), { signal: AbortSignal.timeout(30000) });
        if (!current()) return;
        if (result.status === "pending")
          return schedule(m, kind === "chat" ? 1300 : kind === "video" ? 5000 : 2600);
        if (result.status !== "completed") {
          update(m, {
            state: "failed",
            error: reasons[result.error] || "生成未完成，请检查账户或调整创作描述。",
          });
          return;
        }
        let inserted;
        if (kind === "chat") {
          m.text = result.reply;
          const parsed = parseReply(m.text);
          const { title, prototype, palette } = parsed;
          const report = reportFor(m, parsed, doc.messages);
          if (
            (prototype || palette || report) &&
            state.chatId === m.conversation &&
            (!onPage() || !state.canvas.busy())
          ) {
            const layers = report
              ? reportNodes(report, m.id)
              : prototype
                ? prototypeNodes(prototypeFor(m, prototype), m.id)
                : paletteNodes(palette);
            if (target()?.nodes.length + layers.length <= 600) {
              state.canvas.addToPage(layers, m.pageId, undefined, false);
              if (onPage()) {
                inserted = layers;
                state.canvas.select([]);
              }
            }
          }
          if (title && m.job.originalTitle === doc.title) doc.title = title;
        } else {
          const file = await api(jobURL(m) + "/" + kind, { raw: true, signal: AbortSignal.timeout(130000) });
          if (!current()) return;
          const original = await file.blob();
          const blob = m.job.output
            ? await renderOutput(original, m.job.output).catch(() => {
                toast("本机无法调整尺寸，已保留模型原图。");
                return original;
              })
            : original;
          const source = m.job.patch || blob !== original ? await upload(original) : undefined;
          if (!current()) return;
          const id = m.job.patch ? await composite(m.refs[0], blob, m.job.patch) : await upload(blob);
          if (!current()) return;
          let lastFrame;
          if (kind === "video" && result.hasLastFrame && m.job.settings?.returnLastFrame) {
            // Never lose a playable video when the optional secondary file expires.
            try {
              const frame = await api(jobURL(m) + "/last-frame", {
                raw: true,
                signal: AbortSignal.timeout(63000),
              });
              if (!current()) return;
              lastFrame = await upload(await frame.blob());
            } catch {
              if (current()) toast("原片已保存，模型尾帧暂不可用。可以在视频工具中手动取帧。");
            }
            if (!current()) return;
          }
          const parent = doc.messages.find((row) => row.id === m.job.source);
          const planned = parent && parseReply(parent.text).actions[m.job.index];
          const label =
            planned?.label ||
            (kind === "video" ? "视频" : "图片") +
              " · " +
              (m.job.prompt.replace(/\s+/g, " ").slice(0, 24) || result.model || "参考生成");
          const node = await assetNode(id, label, m.job.prompt).catch(() => null);
          if (!current()) return;
          // Never disrupt an in-progress gesture or replace text the user is still typing.
          while (current() && state.canvas.busy()) await new Promise((resolve) => setTimeout(resolve, 200));
          if (!current()) return;
          if (result.renderer && Object.hasOwn(toolNames, result.renderer)) {
            m.agent =
              result.renderer === "router" && result.model
                ? result.model.slice(0, 200)
                : toolNames[result.renderer];
          }
          if (lastFrame) m.lastFrame = lastFrame;
          if (source && source !== id) m.original = source;
          if (result.canFinalize && m.job.settings?.draft) m.job.canFinalize = true;
          m.result = id;
          if (node && target()?.nodes.length < 600) {
            state.canvas.placeResult(node, m);
            if (onPage() && (planned?.choice || parent?.job.stage === "validate")) state.canvas.select([]);
            const size = Math.round(node.w) + " × " + Math.round(node.h);
            m.text =
              (planned?.label ? "「" + planned.label + "」" : "") +
              (m.refs?.length ? "已生成，原图保留。" : "已放入画布。") +
              " " +
              size;
          } else m.text = "已存入素材库，可下载原文件。";
        }
        update(m, { state: "completed", error: undefined });
        // Completing the first deliverable opens the canvas beside the chat.
        // Fit only after the stage has its final width.
        if (inserted) state.canvas.fit(inserted);
        if (onPage() && kind === "chat" && parseReply(m.text).prototype)
          document
            .querySelector("#prototype-view")
            ?.dispatchEvent(new CustomEvent("prototype-ready", { detail: m }));
        if (
          onPage() &&
          kind === "chat" &&
          parseReply(m.text).discovery &&
          state.panel === "chat" &&
          state.chatId === m.conversation &&
          !state.sending &&
          !document.querySelector("dialog[open]")
        )
          state.reviewReferences?.(m);
        if (!onPage()) toast("「" + (target()?.title ?? "原页面") + "」的创作已完成。");
        else if (state.panel !== "chat" || state.chatId !== m.conversation)
          toast("创作已完成，可在对话记录中查看。");
      } catch (error) {
        if (!current()) return;
        if (error.status === 404)
          update(m, { state: "failed", error: "任务不存在或已过期。请核对生成记录。" });
        else update(m, { state: "paused", error: "暂时无法取得结果，继续查询不会重复提交。" });
      }
    };
    // A second tab may receive the pending id over SSE. Serialize result import
    // and publish its revision before another tab can start the same download.
    const poll = async () => {
      if (!current() || state.session.conflict()) return;
      const work = async () => {
        if (!current()) return;
        const session = state.session;
        await run();
        if (state.session === session && doc.messages.includes(m) && m.job.state !== "pending")
          await session.flush().catch(() => {});
      };
      if (!navigator.locks) return work();
      await navigator.locks.request("pac.art/" + doc.id + "/" + m.id, { ifAvailable: true }, (lock) =>
        lock ? work() : current() && schedule(m, 1600),
      );
    };
    timers.set(
      m.id,
      setTimeout(
        () =>
          poll().catch(() => {
            if (current()) update(m, { state: "paused", error: "暂时无法查询，请稍后继续。" });
          }),
        ms,
      ),
    );
  }
  async function stop(m) {
    if (m.job.state !== "pending") return;
    clear(m);
    if (m.job.kind === "chat") {
      update(m, { state: "stopped" });
      await api(jobURL(m), { method: "DELETE" }).catch(() => toast("已停止查询，Agent 可能仍在运行。"));
    } else update(m, { state: "paused", error: "生成仍在 ACO 运行，已暂停查询。" });
  }
  async function submit(input = state.draft, keepDraft = false, batchPlace, batchApproved = false) {
    if (state.sending) return;
    if (state.refImport?.draft === state.draft) return toast("正在读取参考素材，请稍候再提交。");
    const prompt = markedPrompt(input);
    if (!prompt && !optionalPrompt(input, state.caps)) return;
    const label =
      prompt || (input.kind === "image" ? "高清放大" : input.draftJob ? "草稿转高清" : "参考素材生成视频");
    const placement = batchPlace || (input === state.draft ? state.generators?.placement(input) : undefined);
    const d = structuredClone(input);
    d.prompt = prompt;
    delete d.marks;
    const { caps } = state;
    const chat = d.kind === "chat";
    const brand = activeBrand(state.doc, d);
    const logo = projectLogo(state.doc, d);
    const mediaPrompt = chat ? null : withCamera(d, brandMediaPrompt(brand, prompt));
    if (logo) {
      if (d.refs.length >= modelLimit(d, caps))
        throw Error("项目 Logo 还需要一个参考图位置，请移除一张图片或本次停用项目品牌。");
      d.refs.push(logo);
    }
    if (!caps || (chat && !findAgent(caps, d))) return settings(state);
    if (d.kind === "image" && d.output && !validOutput(d.output)) throw Error("请检查输出尺寸。");
    const guide = !chat && maskStyle(d, activeMedia(d, caps));
    const quote = !chat && mediaQuote(d, caps);
    const estimate = quote ? [quote.model, quote.specs, quote.label].join(" · ") + "。" : "";
    if (d.kind === "image" && d.count > 1) {
      if (d.patch || d.mediaMode === "upscale" || !batchCounts.includes(d.count))
        throw Error("请检查生成数量。");
      let target = state.doc;
      const brandSnapshot = JSON.stringify(target?.projectBrand);
      let pageId = target?.pageId;
      let chatId = state.chatId;
      if ((target?.messages.length ?? 0) + d.count * 2 > 500) throw Error("请在有足够空间的画布上分批生成。");
      renderRequest(d, caps, d.refs);
      const approved = await ask(
        "生成 " + d.count + " 张图片",
        estimate +
          (d.refs.length ? "每次会上传 " + refDescription(d.refs) + "。" : "") +
          "将向 ACO 分别提交 " +
          d.count +
          " 次生成，每次都可能使用账户额度。提交失败后将停止后续提交。",
        undefined,
        "确认生成",
        referenceReview(d, caps, logo),
      );
      if (!approved || state.sending) return;
      if (!target) {
        if (state.doc || caps !== state.caps) throw Error("项目或模型设置已更改，请重新确认。");
        state.sending = true;
        try {
          target = await createProject({ title: d.title || d.prompt.replace(/\s+/g, " ").slice(0, 28) });
          await openProject(target, true);
          pageId = target.pageId;
          chatId = state.chatId;
        } finally {
          state.sending = false;
        }
      }
      for (let i = 0; i < d.count; i++) {
        if (
          state.doc !== target ||
          JSON.stringify(target.projectBrand) !== brandSnapshot ||
          target.pageId !== pageId ||
          state.chatId !== chatId ||
          caps !== state.caps
        ) {
          toast("工作区或模型设置已变更，已停止提交剩余图片。");
          break;
        }
        const columns = d.count <= 4 ? d.count : Math.ceil(Math.sqrt(d.count));
        const position = placement && {
          ...placement,
          x: placement.x + (i % columns) * (placement.w + 48),
          y: placement.y + Math.floor(i / columns) * (placement.h + 48),
        };
        const accepted = await submit({ ...d, count: 1 }, i > 0, position, true);
        if (!accepted) break;
      }
      return;
    }
    if (
      chat &&
      state.doc?.messages.some(
        (m) =>
          inThread(m, state.chatId) &&
          m.job?.kind === "chat" &&
          ["pending", "submitting"].includes(m.job.state),
      )
    )
      throw Error("当前对话仍在输出，请先等待或停止。");
    const mediaPreferences = chat ? routingContext(d, caps) : undefined;
    const plan = chat ? planFor(d, state.doc?.messages ?? [], state.chatId) : null;
    if (mediaPreferences) plan.context = { ...plan.context, mediaPreferences };
    const starting = !state.doc;
    const agent = sourceLabel({ ...state, draft: d });
    if (!chat) renderRequest(d, caps, d.refs);
    if ((caps.preview || (!chat && (caps.image.models || caps.videoModels))) && !batchApproved) {
      const pageId = state.doc?.pageId,
        chatId = state.chatId,
        project = state.doc;
      const rates = chat && findAgent(caps, d)?.rates?.[d.model];
      const textCost = rates
        ? "每百万词元输入 $" + rates.input + "，输出 $" + rates.output + "。最多输出 5,000 词元。"
        : "按实际用量计费。";
      const approved = await ask(
        chat
          ? "发送给 Agent"
          : d.draftJob
            ? "草稿转高清"
            : d.draft
              ? "生成视频草稿"
              : d.kind === "video"
                ? "生成视频"
                : "生成图片",
        (chat
          ? d.model +
            " · " +
            textCost +
            (d.mediaPins && Object.keys(d.mediaPins).length
              ? "本次方案指定 " + Object.values(d.mediaPins).join("、") + "，媒体生成会另行确认。"
              : "") +
            "将通过 ACO 发送需求、近期对话和设计上下文，包括相关偏好、品牌、选区、画布图层与参考素材的文字和色彩摘要。"
          : estimate +
            (!mediaPrompt && d.kind === "video" && !d.draftJob ? "仅使用所选素材，不附加描述。" : "") +
            (d.kind === "video" && d.cameraMove ? "基础镜头 · " + d.cameraMove + "。" : "") +
            "将通过 ACO 使用 PAC 账户额度。" +
            (d.refs.length
              ? "本次将上传 " +
                refDescription(d.refs) +
                (guide === "mask" ? "和局部蒙版" : guide === "markup" ? "和标注图" : "") +
                "。"
              : d.draftJob
                ? "沿用原草稿的提示词、参考素材和时长。"
                : "")) + "实际费用以账户结算为准。",
        undefined,
        chat ? "确认发送" : "确认生成",
        referenceReview(d, caps, logo),
      );
      if (!approved || state.sending) return;
      if (
        state.doc !== project ||
        pageId !== state.doc?.pageId ||
        state.chatId !== chatId ||
        state.caps !== caps
      )
        throw Error("项目或模型设置已更改，请重新确认。");
    }
    if ((state.doc?.messages.length ?? 0) > 498) throw Error("当前项目的对话已满，请新建项目。");
    state.sending = true;
    compose(state);
    try {
      const origin = state.doc,
        initialPage = origin?.pageId,
        initialChat = state.chatId;
      const [personalPreferences, references] = await Promise.all([
        chat ? personalContext(d.instanceId) : undefined,
        chat
          ? Promise.all(d.refs.map((id) => sampleReference(id).catch(() => ({ unreadable: true }))))
          : mediaInputs(d, caps, gateway),
      ]);
      const editGuide = guide ? await patchGuide(d, caps, references[0]) : {};
      if (
        origin !== state.doc ||
        initialPage !== state.doc?.pageId ||
        initialChat !== state.chatId ||
        caps !== state.caps
      )
        throw Error("项目或模型设置已更改，请重新确认。");
      if (!state.doc) {
        const doc = await createProject({ title: d.title || label.replace(/\s+/g, " ").slice(0, 28) });
        await openProject(doc, true);
      }
      const { doc, session, chatId } = state;
      // A clarifying turn may not have named the design. Preserve manual renames.
      const followUp = d.answerTo && doc.messages.find((row) => row.id === d.answerTo);
      const autoTitle = starting || followUp?.job?.originalTitle === doc.title;
      const selected = state.canvas.picked().slice(0, 6);
      const data = chat
        ? {
            instanceId: d.instanceId,
            model: d.model,
            mode: d.mode,
            prompt: plan.prompt ?? d.prompt,
            context: briefContext(
              doc,
              selected,
              d.refs,
              chatId,
              references,
              personalPreferences?.length ? { ...plan?.context, personalPreferences } : plan?.context,
              brand,
            ),
          }
        : { ...renderRequest({ ...d, prompt: mediaPrompt }, caps, references), ...editGuide };
      const meta = {
        conversation: chatId,
        pageId: doc.pageId,
        refs: d.refs,
        ...(plan?.label && { skill: plan.label }),
      };
      const message = makeMessage("assistant", "", {
        ...meta,
        agent: agent.slice(0, 200),
        job: {
          kind: d.kind,
          state: "submitting",
          startedAt: Date.now(),
          ...(chat && { instanceId: d.instanceId, ...(d.authoring && { authoring: d.authoring }) }),
          ...(autoTitle && chat && { originalTitle: doc.title }),
          ...(chat && d.skipProjectBrand && { skipProjectBrand: true }),
          ...(chat && d.mediaPins && Object.keys(d.mediaPins).length && { mediaPins: d.mediaPins }),
          ...(plan?.id && { recipe: plan.id }),
          ...(plan?.stage && { stage: plan.stage }),
          ...(chat && d.skill?.roles?.length === 1 && d.skill.roles[0] === "end" && { endOnly: true }),
          ...(chat && d.skill?.roles?.length === d.refs.length && { roles: d.skill.roles }),
          ...(chat && d.guide && { guide: d.guide.slice(0, 1000) }),
          ...(Number.isInteger(d.skill?.variant) && { variant: d.skill.variant }),
          ...(d.source && { source: d.source, index: d.index }),
          ...(!chat && generationInfo(d, data, quote)),
          ...(d.draftOf && { draftOf: d.draftOf }),
          ...(chat && d.ratio && { ratio: d.ratio }),
          prompt: d.prompt,
          ...(chat && { targets: selected.map((n) => n.id) }),
          ...(d.patch && { patch: d.patch }),
          ...(d.kind === "image" && !d.patch && d.output && { output: d.output }),
          ...(placement && { placement }),
        },
      });
      const parent = d.source && doc.messages.find((row) => row.id === d.source);
      const proposed = parent && parseReply(parent.text).actions[d.index];
      const userText =
        proposed?.prompt === d.prompt
          ? "生成「" +
            (proposed.label || (d.kind === "video" ? "视频" : "图片") + " " + (d.index + 1)) +
            "」" +
            (d.ratio ? " · " + d.ratio : "")
          : label;
      doc.messages.push(makeMessage("user", userText, meta), message);
      if (!keepDraft)
        state.draft = (!chat && state.conversationDraft) || {
          ...newDraft(),
          ...(d.authoring === "plus" && { authoring: "plus" }),
          instanceId: d.instanceId,
          model: d.model,
        };
      state.conversationDraft = null;
      if (
        chat &&
        doc.pages.length === 1 &&
        !doc.nodes.length &&
        !doc.messages.some((row) => row.job && row.job.kind !== "chat")
      )
        state.focus = true;
      if (!chat) state.focus = false;
      if (d.refs.length && innerWidth > 1180 && !state.trayClosed) state.tray = true;
      setPanel(state, "chat");
      session.mark();
      // Save intent first. Only a confirmed job id can be resumed after reload.
      try {
        await session.flush();
      } catch (err) {
        update(message, { state: "failed", error: "保存失败，未提交生成。" });
        throw err;
      }
      let receipt;
      try {
        receipt = await api(gateway + (chat ? "/chat" : "/generate"), {
          method: "POST",
          data,
          signal: AbortSignal.timeout(230000),
        });
        if (!/^pac-(media|plan)-[\w-]{1,64}$/.test(receipt?.id)) throw Error("Missing receipt");
      } catch (error) {
        const known = error.status && error.status < 500;
        update(message, {
          state: "failed",
          error: (known ? error.message : reasons.outcome_unknown).slice(0, 500),
        });
        if (error.code === "settings_changed") await refresh();
        return;
      }
      session.receipt(message, receipt.id);
      if (placement && !keepDraft) state.generators?.accepted(d.kind);
      if (chat) void rememberRequest(d.instanceId, d.prompt);
      renderMessages(state, true);
      if (!chat) state.canvas.showPending?.();
      await session.flush();
      schedule(message);
      return true;
    } finally {
      state.sending = false;
      if (state.doc && !chat) renderMessages(state);
      compose(state);
    }
  }
  return {
    submit,
    stop,
    resume(m) {
      if (m.job.state !== "paused" || !m.job.id) return;
      update(m, { state: "pending", error: undefined });
      schedule(m);
    },
    restore() {
      for (const m of state.doc.messages) if (m.job?.state === "pending") schedule(m);
    },
    detach() {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}
