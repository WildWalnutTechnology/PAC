import { reuseMedia } from "./generationData.js";
import { activeMedia } from "./mediaModels.js";
import { $, ask, button, dialog, mediaURL, menu, storage, toast, uid } from "./common.js";
import { arrange, arrangeBlocks } from "./alignment.js";
import { editClip } from "./film.js";
import { artifactAction, isArtifact } from "./artifacts.js";
import { parseReply } from "./creative.js";
import { proposalFor, pending, deliveryHints } from "./workflow.js";
import { newDraft, addRefs, batchProblem, importingReferences } from "./composer.js";
import { videoGroup } from "./videoPanel.js";
import { bounds, layerName, raster, sampleImage, toBlob, upload } from "./render.js";
import { customizeBar } from "./toolOrder.js";
import { contextMenu, prompts, selection, setPanel } from "./studio.js";
import {
  background,
  exportDialog,
  exportNodes,
  original,
  preview,
  properties,
  regionEditor,
  reviewEdit,
  uncrop,
} from "./editors.js";
import { pickAsset } from "./home.js";
import { itemEditor } from "./library.js";

const imageCommands = {
  "edit-image": "保留主体和构图，",
  "remove-bg": "移除背景，精确保留主体、边缘和细节，使用透明背景。",
  "replace-text": "仅修改画面中的文字，保持字体、字重和原排版。将“”替换为“”。",
  upscale: "提升清晰度和纹理细节，减少压缩痕迹，保持构图、文案、色彩与主体不变。",
  animate: "以此画面为首帧，镜头平稳推进，保持主体造型和光照一致。",
};
const helpRows = [
  ["C", "添加评论"],
  ["双击标签 / 右键", "重命名 / 页面菜单"],
  ["Alt + 点击页面", "复制页面"],
  ["V / H", "选择 / 抓手"],
  ["空格 + 拖动", "平移画布"],
  ["滚轮或双指捏合", "缩放画布"],
  ["R / O / L / F", "矩形 / 椭圆 / 直线 / 画板"],
  ["P / T", "画笔 / 文字"],
  ["A / S", "生成图片 / 视频"],
  ["Shift + 点击", "多选图层"],
  ["Shift + 拖动", "沿水平或垂直方向移动"],
  ["Alt + 拖动", "临时关闭对齐吸附"],
  ["M / ⌘ / Ctrl + 点击图片", "标记图片中的对象"],
  ["Tab", "快捷编辑所选图片"],
  ["@", "引用画布或素材"],
  ["Alt + 点击", "选中组内图层"],
  ["⌘ / Ctrl + G", "组合，加 Shift 取消组合"],
  ["⌘ / Ctrl + D", "创建副本"],
  ["⌘ / Ctrl + Z", "撤销，加 Shift 重做"],
  ["⌘ / Ctrl + 0", "适应画布"],
  ["[ / ]", "下移 / 上移一层"],
  ["方向键", "移动一像素，加 Shift 移动十像素"],
];
export function help() {
  dialog(
    "使用 PAC Art",
    '<div class="guide"><h3>用自己的 Agent 创作</h3>' +
      "<p>在输入框选择 Agent 和模型。输入 / 选技能，按 Tab 补全示例，输入 @ 引用图片或品牌。需要补充资料时，可以在问题卡上选择、填写或跳过。生成前请核对参考图和参数，图片及视频使用 ACO 的媒体设置，可能消耗额度。</p>" +
      "<h3>编辑画布</h3><p>拖入图片或视频，双击文字修改。选中多个图层可组合，按住空格拖动画布。点击 @ 可引用画布图片。抠图、变清晰、实物效果和调色可在本机完成。生成式编辑需要连接支持参考图的模型。</p>" +
      "<h3>快捷键</h3>" +
      helpRows
        .map(([key, detail]) => "<div><span>" + detail + "</span><kbd>" + key + "</kbd></div>")
        .join("") +
      "</div>",
    button("done", "", "知道了", "primary", true),
  );
}
export function historyMenu(state, anchor, openChat) {
  const list = new Map();
  for (const m of state.doc.messages) {
    const id = m.conversation ?? "default";
    if (!list.has(id) && m.role === "user") list.set(id, m.text.slice(0, 36));
  }
  if (!list.size) return toast("还没有对话记录。");
  menu(
    anchor,
    [...list].reverse().map(([id, title]) => [title, "MessageSquare", id, state.chatId === id]),
    openChat,
  );
}
function originalImage(n) {
  return n.kind === "image" && !n.angle && !n.flipX && !n.flipY && !n.crop && (n.opacity ?? 1) === 1;
}
export async function selectionAsset(canvas, list) {
  const n = list[0];
  if (list.length === 1 && originalImage(n)) return n.asset;
  const { nodes, area } = exportNodes(canvas, list);
  const b = area ?? bounds(nodes);
  const rendered = await raster(nodes, { area, scale: Math.min(1, 4096 / Math.max(b.w, b.h)) });
  return upload(await toBlob(rendered));
}
export function studioActions(state, env) {
  const { direct, run, jobs, pac, newProject, place, askFiles, report } = env;
  function openChat(chatId) {
    $("#prototype-view")?.remove();
    state.chatId = chatId;
    storage.set("chat-" + state.doc.id, chatId);
    direct({ kind: "chat", prompt: "", refs: [] });
  }
  return async function act(action, anchor, id, i, event) {
    const { canvas, doc, draft, session } = state;
    if (!canvas) return;
    const list = canvas.picked(),
      node = list[0];
    const m = doc.messages.find((msg) => msg.id === id);
    if (["focus-chat", "toggle-refs", "toggle-chat", "show-job"].includes(action))
      $("#prototype-view")?.remove();
    const active = () => doc === state.doc && list.every((n) => doc.nodes.includes(n));
    const reference = (ids, slot) => {
      if (draft !== state.draft || state.sending || state.refImport?.draft === draft) return;
      const fresh = [...new Set(ids)].filter((id) => !draft.refs.includes(id));
      if (fresh.length && !addRefs(state, fresh, slot)) return;
      if (ids.includes(draft.autoRef)) delete draft.autoRef;
      if (state.panel === "closed") setPanel(state, "chat", true);
      else $("#prompt").focus();
    };
    if (m?.pageId && m.pageId !== doc.pageId && ["locate", "proposal", "produce"].includes(action)) {
      if (doc.pages.some((p) => p.id === m.pageId)) state.pages.activate(m.pageId);
      else if (action !== "locate") return toast("原页面已删除，无法应用到该页面。");
    }
    if (
      state.panel === "dock" &&
      ["close-dock", "escape", "tool", "toggle-chat", "focus-chat", "drawing", "toggle-refs"].includes(action)
    ) {
      const hide = state.dockSolo || innerWidth <= 760;
      state.draft = state.conversationDraft ?? {
        ...newDraft(),
        instanceId: draft.instanceId,
        model: draft.model,
      };
      state.conversationDraft = null;
      setPanel(state, hide ? "closed" : "chat");
      if (action === "close-dock" || action === "escape") return;
    }
    if (action === "project-menu")
      return menu(
        anchor,
        [
          ["返回首页", "House", "home"],
          ["新建项目", "FilePlus2", "new"],
          ["我的项目", "FolderClosed", "projects"],
          "-",
          ["重命名", "Pencil", "rename"],
          [doc.starred ? "取消星标" : "添加星标", "Star", "star"],
          ["创建副本", "Copy", "save-copy"],
          ["版本记录", "History", "canvas-history"],
          ["项目品牌", "Palette", "project-brand", !!doc.projectBrand],
          ["生成文件", "Files", "generated-files", state.overview?.isOpen("generated-files")],
          ["导出作品", "Download", "export"],
          "-",
          ["交给 PAC 对话处理", "MessageSquare", "ask-pac"],
          ["连接设置", "SlidersHorizontal", "settings"],
          ["画布背景", "Palette", "background"],
          ["智能参考线", "ScanLine", "guides", storage.get("guides", true)],
          ["显示网格", "Grid2x2", "grid", $("#viewport").classList.contains("grid")],
          ["外观", "Sun", "theme"],
          ["使用指南", "CircleHelp", "help"],
        ],
        (name) => run(name, anchor),
      );
    if (action === "rename") {
      const title = await ask("项目名称", "", doc.title);
      if (title && active()) {
        doc.title = title;
        session.mark();
      }
      return;
    }
    if (action === "star") {
      doc.starred = !doc.starred;
      session.mark();
      return toast(doc.starred ? "已添加星标" : "已取消星标");
    }
    if (action === "save") {
      await session.flush();
      return toast("项目已保存");
    }
    if (action === "ask-pac") {
      await session.flush();
      const sent = pac.askAgent({ ...report(), prompt: "请根据 PAC Art 当前项目和所选图层，帮我继续设计。" });
      if (!sent) toast("请在 PAC 桌面打开项目后使用。");
      return;
    }
    if (action === "zoom")
      return menu(
        anchor,
        [
          ["放大", "Plus", "zoom-in", "⌘+"],
          ["缩小", "Minus", "zoom-out", "⌘−"],
          ["适应画布", "Maximize", "fit", "⌘0"],
          node && ["适应选区", "Scan", "fit-selection"],
          ["实际大小", "Focus", "actual", "⌘1"],
          "-",
          ["小地图", "Map", "minimap", state.overview?.isOpen("minimap")],
        ],
        (key) => (key === "minimap" ? run(key, anchor) : canvas.command(key)),
      );
    if (action === "no-fill" && node) return canvas.styleProperty("noFill", !node.noFill);
    if (action === "finish-brush") return canvas.setTool("select");
    if (action === "tool") {
      canvas.setTool(anchor.dataset.tool);
      return;
    }
    if (action === "shapes")
      return menu(
        anchor,
        [
          ["矩形", "Square", "rect", "R"],
          ["椭圆", "Circle", "ellipse", "O"],
          ["直线", "Minus", "line", "L"],
          ["画板", "Frame", "frame", "F"],
        ],
        canvas.setTool,
      );
    if (action === "import-menu")
      return menu(
        anchor,
        [
          ["从设备上传", "Upload", "import"],
          ["我的素材", "Images", "library"],
        ],
        (name) => run(name, anchor),
      );
    if (action === "library") return pickAsset(state, false);
    if (action === "import") return askFiles("canvas");
    if (action === "focus-chat") {
      state.focus = !state.focus;
      state.maximized = state.focus;
      setPanel(state, "chat");
      if (!state.focus && !canvas.busy()) canvas.fit();
      return;
    }
    if (action === "toggle-refs") return state.sources?.toggle(action);
    if (action === "toggle-chat") {
      if (state.focus) {
        state.focus = false;
        state.maximized = false;
        setPanel(state, "chat");
        if (!canvas.busy()) canvas.fit();
        return;
      }
      setPanel(state, state.panel === "chat" ? "closed" : "chat");
      if (canvas.visible().length && !canvas.busy()) canvas.fit();
      return;
    }
    if (action === "close-dock" || action === "escape") {
      if (innerWidth <= 760) setPanel(state, "closed");
      $("#layer-panel").hidden = true;
      return;
    }
    if (action === "image" || action === "video") {
      canvas.setTool("select");
      if (state.panel === "dock" && draft.kind === action) return $("#prompt").focus();
      const previous = state.generators?.draft(action);
      return direct(
        previous ?? (draft.kind === action ? draft : { kind: action, prompt: "", refs: [] }),
        true,
      );
    }
    if (action === "suggest") return direct({ kind: "chat", prompt: prompts[i][2], refs: [] });
    if (action === "new-chat") return openChat(uid());
    if (action === "chat-history") return historyMenu(state, anchor, openChat);
    if (action === "show-job") {
      state.chatId = m.conversation ?? "default";
      storage.set("chat-" + doc.id, state.chatId);
      return setPanel(state, "chat");
    }
    if ((action === "report-preview" || action === "report-download") && node?.reportOf) {
      const source = doc.messages.find((msg) => msg.id === node.reportOf);
      if (!source) return toast("看板消息不可用。");
      return artifactAction(
        action === "report-preview" ? "review-open" : "review-html",
        state,
        source,
        0,
        () => {
          state.focus = false;
          state.maximized = false;
          setPanel(state, innerWidth <= 760 ? "closed" : "chat");
        },
        direct,
      );
    }
    if ((action === "prototype-preview" || action === "prototype-download") && node?.prototypeOf) {
      const source = doc.messages.find((msg) => msg.id === node.prototypeOf);
      if (!source || !parseReply(source.text).prototype) return toast("原型消息不可用。");
      return artifactAction(
        action === "prototype-preview" ? "screen-play" : "screen-save",
        state,
        source,
        node.prototypePage,
        () => {
          state.focus = false;
          state.maximized = false;
          setPanel(state, innerWidth <= 760 ? "closed" : "chat");
        },
        direct,
      );
    }
    if (action === "draft-example" && m) {
      const skill = parseReply(m.text).skillDraft;
      if (!skill) return;
      await newProject({ title: skill.title + " · 试用" });
      state.focus = true;
      return direct({
        kind: "chat",
        personal: skill.title,
        prompt: [skill.prompt, skill.example].filter(Boolean).join("\n\n"),
      });
    }
    if (m && isArtifact(action))
      return artifactAction(
        action,
        state,
        m,
        i,
        () => {
          state.focus = false;
          state.maximized = false;
          setPanel(state, innerWidth <= 760 ? "closed" : "chat");
        },
        direct,
      );
    if (action === "stop") return jobs.stop(m);
    if (action === "resume") return jobs.resume(m);
    if (action === "next-output") {
      const target = $('[data-card="' + id + "-" + i + '"]');
      target?.scrollIntoView({ block: "center" });
      $("[data-act=proposal]", target)?.focus({ preventScroll: true });
      return;
    }
    if (action === "continue-design") {
      const lastResult = doc.messages.findLast(
        (row) => row.job?.source === m.id && row.result && row.job.kind === "image",
      );
      const prompt = deliveryHints(m)[i];
      if (prompt)
        return direct({ kind: "chat", prompt, refs: lastResult ? [lastResult.result] : (m.refs ?? []) });
      return;
    }
    if (action === "use-result" && m?.result) return reference([m.result]);
    if (action === "edit-result") return direct({ kind: "chat", prompt: "只修改", refs: [m.result] });
    if (action === "copy-reply") {
      await navigator.clipboard.writeText(m.job?.kind === "chat" ? parseReply(m.text).text : m.text);
      return toast("已复制回复");
    }
    if (action === "finish-draft" || (action === "retry" && m?.job?.draftOf)) {
      const { finalizeDialog } = await import("./generationDetails.js");
      if (state.doc === doc) return finalizeDialog(state, m, jobs);
      return;
    }
    if (action === "generation-details") {
      const item =
        m ?? doc.messages.findLast((row) => row.result === node?.asset && row.job?.kind === node?.kind);
      if (!item?.result) return toast("未找到此素材的生成记录。");
      const { generationDetails } = await import("./generationDetails.js");
      if (doc === state.doc) return generationDetails(state, item, direct, original, jobs);
      return;
    }
    if (action === "retry" && m.job.kind !== "chat") return direct(reuseMedia(m, state.caps));
    if (action === "retry")
      return direct({
        kind: m.job.kind,
        ...(m.job.skipProjectBrand && { skipProjectBrand: true }),
        prompt: m.job.prompt,
        refs: m.refs ?? [],
        patch: m.job.patch,
        ...(m.job.authoring && { authoring: m.job.authoring }),
        ...(m.job.mediaPins && { mediaPins: m.job.mediaPins }),
        ...(m.job.recipe && { skill: { id: m.job.recipe, variant: m.job.variant, roles: m.job.roles } }),
      });
    if (action === "proposal" || action === "produce") {
      const item = parseReply(m.text).actions[i];
      if (item.kind === "edit") return reviewEdit(state, item.edits, m.job.targets ?? []);
      if (item.kind === "layout") {
        const group = uid();
        const frame = {
          id: uid(),
          kind: "frame",
          x: 0,
          y: 0,
          w: 800,
          h: 1000,
          color: "#ffffff",
          name: "Agent 版式",
        };
        state.focus = false;
        state.maximized = false;
        setPanel(state, innerWidth <= 760 ? "closed" : "chat");
        canvas.add([frame, ...item.nodes.map((n) => ({ ...n, id: uid(), group }))]);
        canvas.select([]);
        return;
      }
      const plan = proposalFor(m, i, doc.messages, state.caps, storage.get("image-tool", ""), doc);
      if (!plan || state.sending) return;
      if (plan.current && pending(plan.current)) return toast("这一项已经提交，请查看原任务。");
      if (plan.missingStart) return toast("当前只有尾帧，请用「复用描述」补充首帧。");
      if (plan.clip) toast("生成支持的参考图数量有限，请在发送前核对。");
      if (plan.wait) toast("首张参考尚未完成，可以先调整方案。");
      direct(plan.draft);
      if (action === "produce" && plan.allowed) return jobs.submit();
      return;
    }
    if (action === "locate") {
      const target = doc.nodes.findLast((n) => n.asset === m.result && !n.hidden);
      if (target) {
        if (state.focus) {
          state.focus = false;
          state.maximized = false;
          setPanel(state, "chat");
        }
        if (innerWidth <= 760) setPanel(state, "closed");
        return canvas.select([target.id], true);
      }
      return preview(m.result, "生成结果", true);
    }
    if (action === "guides") {
      const enabled = !storage.get("guides", true);
      storage.set("guides", enabled);
      return toast(enabled ? "已开启智能参考线。按住 Alt 拖动可临时关闭。" : "已关闭智能参考线。");
    }
    if (action === "grid") {
      storage.set("grid", $("#viewport").classList.toggle("grid"));
      return;
    }
    if (action === "background") return background(state);
    if (action === "canvas-history" || action === "layer-history") {
      const { showHistory } = await import("./layerHistory.js");
      if (!active()) return;
      if (action === "layer-history" && list.length !== 1) return toast("请选择一个图层。");
      return showHistory(state, action === "layer-history" ? list[0] : null);
    }
    if (action === "layers") {
      $("#layer-panel").hidden = !$("#layer-panel").hidden;
      return selection(state, list);
    }
    if (["select-layer", "hide-layer", "lock-layer"].includes(action)) {
      const ids = new Set(list.map((n) => n.id));
      if (event?.shiftKey && action === "select-layer") {
        if (ids.has(id)) ids.delete(id);
        else ids.add(id);
        canvas.select([...ids]);
      } else canvas.select([id], event?.detail === 2);
      if (action !== "select-layer") canvas.command(action.split("-")[0]);
      return;
    }
    if (action === "customize-toolbar")
      return customizeBar(state, list, () => {
        if (!active()) return;
        selection(state, canvas.picked());
        $('#context [data-act="more"]')?.focus({ preventScroll: true });
      });
    if (action === "more") return contextMenu(anchor, state, (name) => run(name, anchor));
    if (action === "save-asset" || action === "flatten") {
      const { saveToKit, flattenSelection } = await import("./canvasAssets.js");
      if (!active() || canvas.busy()) return;
      if (action === "flatten") return flattenSelection(state, list);
      if (list.length === 1 && ["image", "video"].includes(node.kind)) return saveToKit(state, node);
      return toast("请选择一张图片或视频。");
    }
    if (action === "export") return exportDialog(state);
    if (action === "properties" && node) return properties(canvas);
    if (action === "vector-download" && node?.vector) {
      const { renderDesign } = await import("./exportDesign.js");
      return renderDesign(
        {
          type: "svg",
          title: layerName(node),
          scale: 1,
          slides: [{ nodes: list, area: bounds(list), title: layerName(node), background: "auto" }],
        },
        active,
      );
    }
    if (action === "original" && node) {
      const source = doc.messages.findLast((row) => row.result === node.asset && row.original);
      return original(source?.original ?? node.asset, layerName(node));
    }
    if (action === "preview" && node) return preview(node.asset, layerName(node));
    if (action === "extract-palette" && node?.kind === "image") {
      const { palette } = await sampleImage(mediaURL(node.asset), node.crop);
      if (!active()) return;
      if (!palette.length) return toast("这张图片没有可提取的颜色。");
      return itemEditor(state, {
        type: "brand",
        title: layerName(node).slice(0, 60) + " · 配色",
        palette,
        prompt: "沿用参考图的配色，以第一种颜色为主色，其余颜色用于辅助和点缀。",
      });
    }
    if (["clip-enhance", "clip-cutout"].includes(action) && node?.kind === "video") {
      const { editVideo } = await import("./videoEditor.js");
      if (active()) return editVideo(state, node, action.slice(5));
      return;
    }
    if (["clip-edit", "clip-remake"].includes(action) && node?.kind === "video") {
      return editClip(
        state,
        node.asset,
        null,
        () => {
          state.focus = false;
          state.maximized = false;
          setPanel(state, innerWidth <= 760 ? "closed" : "chat");
        },
        direct,
        action === "clip-remake",
      );
    }
    if (action === "capture") {
      const asset = await selectionAsset(canvas, list);
      if (active()) await place(asset, "视频截图");
      return;
    }
    if (action === "quick-edit" && node?.kind === "image") {
      const target = $("#inline-edit");
      target.dataset.id = node.id;
      target.innerHTML =
        '<div><textarea rows="2" maxlength="3500" placeholder="描述你想要的编辑…" aria-label="快捷编辑描述"></textarea>' +
        button("cancel-edit", "X", "关闭快捷编辑") +
        button("edit-apply", "ArrowUp", "调整生成参数", "primary", true) +
        "</div><footer></footer>";
      const examples = [
        ["背景环境", "Mountain", "只修改背景为"],
        ["文字质感", "Type", "保留原文，将字形质感改成"],
        ["配色方案", "Palette", "仅调整配色为"],
        ["光线", "Sun", "保持构图，将光线改为"],
        ["镜头视角", "Camera", "将拍摄角度变为"],
        ["增加元素", "Plus", "在图中添加"],
        ["画面风格", "Brush", "将整体画风改为"],
        ["移除元素", "Eraser", "自然地移除画面中的"],
        ["材质", "Layers", "将主体材质替换为"],
      ];
      let start = 0;
      const hints = () => {
        $("footer", target).innerHTML =
          examples
            .slice(start, start + 3)
            .map(([label, glyph, prompt]) =>
              button("hint", glyph, label, "", true, 'data-value="' + prompt + '"'),
            )
            .join("") + button("next-edit-hints", "RefreshCw", "换一换");
      };
      hints();
      target.hidden = false;
      const input = $("textarea", target);
      const box = $("#selection").getBoundingClientRect(),
        stage = $("#stage").getBoundingClientRect();
      target.style.left =
        Math.max(
          8,
          Math.min(
            stage.width - target.offsetWidth - 8,
            box.left - stage.left + (box.width - target.offsetWidth) / 2,
          ),
        ) + "px";
      target.style.top =
        Math.max(8, Math.min(stage.height - target.offsetHeight - 12, box.bottom - stage.top + 10)) + "px";
      target.onclick = async (e) => {
        const b = e.target.closest("button");
        if (!b) return;
        e.stopPropagation();
        if (b.dataset.act === "cancel-edit") {
          target.hidden = true;
          return;
        }
        if (b.dataset.act === "next-edit-hints") {
          start = (start + 3) % examples.length;
          hints();
          $("[data-act=next-edit-hints]", target).focus({ preventScroll: true });
          return;
        }
        if (b.dataset.act === "hint") {
          input.value =
            (input.value && !examples.some(([, , text]) => text === input.value)
              ? input.value.trimEnd() + "，"
              : "") + b.dataset.value;
          input.value = input.value.slice(0, input.maxLength);
          input.focus();
          return;
        }
        if (!input.value.trim()) return input.focus();
        try {
          const ref = await selectionAsset(canvas, list);
          if (!active() || target.hidden) return;
          target.hidden = true;
          direct(
            { kind: "image", prompt: input.value.trim() + "。保留其余构图、文字与细节。", refs: [ref] },
            true,
          );
        } catch (error) {
          toast(error.message);
        }
      };
      input.onkeydown = (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          input.blur();
          target.hidden = true;
        }
        if (e.key === "Enter" && !e.isComposing && !e.shiftKey) {
          e.preventDefault();
          $("[data-act=edit-apply]", target).click();
        }
      };
      input.focus();
      return;
    }
    if (action === "crop" || action === "region")
      return regionEditor(state, node, action === "region", direct);
    if (action === "uncrop") return uncrop(canvas, node);
    if (action === "reuse") return direct({ kind: node.kind, prompt: node.prompt, refs: [] }, true);
    if (action === "to-prompt" && list.length) {
      const canSplit = list.every((n) => n.kind === "image" || n.kind === "video");
      const choose = async (separate) => {
        if (!active() || draft !== state.draft) return;
        const model = draft.kind === "video" && activeMedia(draft, state.caps);
        const slot = model && videoGroup(draft, model) === "references" ? { group: "references" } : undefined;
        const raw = separate
          ? list.map((n, i) => (n.kind === "video" || originalImage(n) ? n.asset : i + ".png"))
          : ["selection.png"];
        const extra = [...new Set(raw)].filter((id) => !draft.refs.includes(id));
        const problem = batchProblem(state, extra, slot);
        if (problem) return toast(problem);
        const ids = await importingReferences(state, async (current) => {
          if (!separate) return [await selectionAsset(canvas, list)];
          const items = [];
          for (const n of list) {
            if (!current() || !active()) return;
            items.push(n.kind === "video" ? n.asset : await selectionAsset(canvas, [n]));
          }
          return items;
        });
        if (ids && active()) reference(ids, slot);
      };
      if (!canSplit || list.length === 1) return choose(canSplit);
      return menu(
        anchor,
        [
          ["分别引用", "Images", true, list.length + " 项"],
          ["合成一张图片", "Layers", false],
        ],
        choose,
      );
    }
    if (Object.hasOwn(imageCommands, action)) {
      const ref = await selectionAsset(canvas, list);
      if (!active() || draft !== state.draft) return;
      direct(
        {
          kind: action === "animate" ? "video" : "image",
          prompt: imageCommands[action],
          refs: [ref],
          ...(action === "upscale" &&
            activeMedia({ kind: "image" }, state.caps)?.modes?.includes("upscale") && {
              mediaMode: "upscale",
              resolution: "2K",
              skipProjectBrand: true,
            }),
          ...(action === "remove-bg" &&
            activeMedia({ kind: "image" }, state.caps)?.backgrounds?.includes("transparent") && {
              background: "transparent",
            }),
        },
        true,
      );
      return;
    }
    if (action === "arrange" || action.startsWith("align-") || action.startsWith("space-")) {
      const blocks = arrangeBlocks(doc.nodes, list, bounds, canvas.contained);
      if (blocks.length < 2) return toast("请先选择至少两个独立的图层或组合。");
      if (action === "arrange")
        return menu(
          anchor,
          [
            ["左对齐", "AlignLeft", "align-left"],
            ["水平居中", "AlignHorizontalJustifyCenter", "align-x"],
            ["右对齐", "AlignRight", "align-right"],
            "-",
            ["顶部对齐", "ArrowUpToLine", "align-top"],
            ["垂直居中", "AlignVerticalJustifyCenter", "align-y"],
            ["底部对齐", "ArrowDownToLine", "align-bottom"],
            ...(blocks.length > 2
              ? ["-", ["水平等距", "Columns3", "space-x"], ["垂直等距", "Rows3", "space-y"]]
              : []),
          ],
          (name) => run(name, anchor),
        );
      return canvas.mutate(() => arrange(blocks, action));
    }
    if (action === "bold" || action === "italic") return canvas.patch({ [action]: !node[action] });
    if (action.startsWith("text-")) return canvas.patch({ align: action.slice(5) });
    if (action === "new") return newProject();
    canvas.command(action);
  };
}
