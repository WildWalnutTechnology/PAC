import { $, $$, api, button, clamp, dialog, onPanelClose, download, icon, toast } from "./common.js";
import { compose, addRef } from "./composer.js";
import { upload, toBlob } from "./render.js";
import { referenceCapacity } from "./kitData.js";
import { readTextLines } from "./textRecognition.js";

import { attachment, maxFileSize, loadPdf, extractPdfText } from "./pdfDocument.js";
const controls = () =>
  '<section class="pdf-preview">' +
  '<div class="pdf-stage"><div role="status">正在读取 PDF…</div><canvas hidden></canvas></div>' +
  '<aside><header><b>选择页面</b><span class="spacer"></span>' +
  '<button data-prev aria-label="上一页">' +
  icon("ChevronLeft", 16) +
  "</button>" +
  '<input type="number" min="1" value="1" aria-label="PDF 页码"><span data-total></span>' +
  '<button data-next aria-label="下一页">' +
  icon("ChevronRight", 16) +
  "</button></header>" +
  '<label><input type="checkbox" name="picture" checked> 引用本页图片</label>' +
  '<div class="pdf-text-row"><label><input type="checkbox" name="text"> 添加本页文字</label><span class="spacer"></span>' +
  '<button type="button" data-scan hidden title="在浏览器内识别本页的简体中文和英文">识别扫描文字</button></div>' +
  '<textarea aria-label="PDF 参考文字" placeholder="当前页面没有可提取的文字，可以补充说明。" maxlength="4000"></textarea>' +
  "<small>仅将勾选的内容放进草稿。提交给设计 Agent 时，图片提供尺寸和配色等摘要，PDF 原文件不会发送。</small>" +
  "</aside></section>";

export async function openPdf(state, source, place, point) {
  const file = source instanceof File ? source : null;
  if (file && file.size > maxFileSize) throw Error("PDF 文件不能超过 20 MB。");
  if (!file && !/^[a-f0-9]{64}\.pdf$/.test(source.asset)) throw Error("请选择 PDF 文件。");
  const title = (file?.name || source.title || "参考文档").slice(0, 240);
  const { doc, draft } = state;
  const modal = dialog(
    title,
    controls(),
    (!file
      ? button("pdf-download", "Download", "下载原件")
      : doc
        ? button("pdf-store", "Bookmark", "只保存原件", "", true)
        : "") +
      '<span class="spacer"></span>' +
      button("pdf-place", "Plus", "放入画布", "secondary", true) +
      button("pdf-use", "AtSign", "加入草稿", "primary", true),
  );
  modal.dataset.panel = "pdf-reference";
  const panel = $(".pdf-preview", modal),
    number = $('input[type="number"]', panel);
  const canvas = $("canvas", panel),
    message = $('[role="status"]', panel),
    field = $("textarea", panel);
  const text = $('[name="text"]', panel),
    picture = $('[name="picture"]', panel);
  const scan = $("[data-scan]", panel);
  let recognition;
  function stopScanning() {
    recognition?.abort();
    recognition = null;
    scan.textContent = "识别扫描文字";
  }
  const prev = $("[data-prev]", panel),
    next = $("[data-next]", panel);
  const use = $("[data-act=pdf-use]", modal),
    put = $("[data-act=pdf-place]", modal);
  const save = $("[data-act=pdf-store]", modal),
    original = $("[data-act=pdf-download]", modal);
  const active = () => modal.open && panel.isConnected && state.doc === doc;
  let task,
    pdf,
    renderTask,
    currentPage,
    cursor = 1,
    ready = false,
    writing = false;
  const controller = new AbortController();
  const done = new Promise((resolve) =>
    onPanelClose(modal, panel, () => {
      stopScanning();
      controller.abort();
      renderTask?.cancel();
      void task?.destroy().catch(() => {});
      canvas.width = canvas.height = 0;
      resolve();
    }),
  );
  if (original)
    original.onclick = () =>
      download(attachment(source.asset), title.endsWith(".pdf") ? title : title + ".pdf");
  function enable() {
    for (const el of $$("input,textarea,button", panel)) el.disabled = writing || !ready;
    field.disabled = text.disabled = writing || !ready || !!recognition;
    number.disabled = writing || !pdf || !!renderTask;
    prev.disabled = number.disabled || cursor <= 1;
    next.disabled = number.disabled || cursor >= pdf?.numPages;
    use.disabled =
      !ready || writing || !!recognition || (!picture.checked && (!text.checked || !field.value.trim()));
    put.disabled = !ready || writing;
    if (save) save.disabled = writing || !pdf;
  }
  function show(messageText) {
    message.textContent = messageText;
    message.hidden = !messageText;
    canvas.hidden = !!messageText;
  }
  scan.onclick = async () => {
    if (recognition) {
      stopScanning();
      enable();
      return;
    }
    if (!active() || !ready || writing || field.value.trim()) return;
    const run = (recognition = new AbortController());
    const current = () => active() && recognition === run;
    scan.textContent = "取消识别";
    enable();
    try {
      const lines = await readTextLines(canvas, "both", run.signal, (n) => {
        if (current()) scan.textContent = "取消识别 · " + n + "%";
      });
      if (!current()) return;
      const content = lines
        .map((line) => line.value)
        .join("\n")
        .trim();
      if (!content) return toast("未识别到可用文字，可以手动填写说明。");
      field.value = content.slice(0, 4000);
      if (content.length > 4000) toast("已保留前 4000 字，请校对后再使用。");
      text.checked = true;
      scan.hidden = true;
    } catch {
      if (current()) toast("文字识别未完成，可重新识别或手动输入。");
    } finally {
      if (current()) {
        stopScanning();
        enable();
        if (field.value) field.focus();
      }
    }
  };
  async function pageAt(request) {
    if (!pdf || writing || !active()) return;
    stopScanning();
    scan.hidden = true;
    ready = false;
    cursor = clamp(Math.round(request) || cursor, 1, pdf.numPages);
    number.value = cursor;
    enable();
    number.disabled = prev.disabled = next.disabled = true;
    show("正在加载第 " + cursor + " 页…");
    try {
      currentPage?.cleanup();
      const page = await pdf.getPage(cursor);
      if (!active()) return;
      currentPage = page;
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(2.5, 2048 / Math.max(size.width, size.height)) });
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      const ctx = canvas.getContext("2d");
      renderTask = page.render({ canvasContext: ctx, viewport, annotationMode: 0 });
      await renderTask.promise;
      renderTask = null;
      if (!active()) return;
      const content = await extractPdfText(page);
      if (!active()) return;
      field.value = content.slice(0, 4000);
      scan.hidden = !!content;
      if (content.length > 4000) toast("本页文字超过 4000 字，已保留前 4000 字，请编辑后再使用。");
      text.checked = !!content && draft.kind === "chat";
      ready = true;
      show("");
    } catch {
      if (active()) show("无法显示此页，请换一页或使用其他 PDF。");
    } finally {
      if (active()) {
        enable();
        number.disabled = false;
        prev.disabled = cursor <= 1;
        next.disabled = cursor >= pdf.numPages;
      }
    }
  }
  async function apply(mode) {
    if (writing || !pdf || !active() || (!ready && mode !== "save")) return;
    stopScanning();
    writing = true;
    enable();
    try {
      if (state.draft !== draft) throw Error("当前草稿已变更，请重新选择参考。");
      const include = mode === "draft" && text.checked && field.value.trim();
      const prompt = include
        ? [draft.prompt, "参考资料（第 " + cursor + " 页）\n" + include].filter(Boolean).join("\n\n")
        : draft.prompt;
      if (prompt.length > 4000) throw Error("合并后的文字超过 4000 字，请先缩短参考文字。");
      if (mode === "draft" && picture.checked && !referenceCapacity(draft, doc, state.caps))
        throw Error("请先移除其他参考图，或只选本页文字。");
      if (file && doc) {
        const saved = await api("api/attachments", { method: "POST", binary: file });
        if (!active()) return;
        state.sources.remember({ source: "file", type: "document", title, asset: saved.id });
      }
      const label = title.replace(/\.pdf$/i, "").slice(0, 90) + " · 第 " + cursor + " 页";
      const id =
        mode === "canvas" || (mode === "draft" && picture.checked)
          ? await upload(await toBlob(canvas, "image/jpeg"))
          : null;
      if (!active()) return;
      if (id && doc) state.sources.remember({ source: "file", type: "image", asset: id, title: label });
      modal.close();
      if (mode === "canvas") await place(id, label, undefined, point);
      else if (mode === "draft") {
        draft.prompt = prompt;
        if (state.panel === "closed" && doc) state.openChat();
        if (id) addRef(state, id);
        compose(state, true);
      } else toast("原件已保存到项目参考。");
    } catch (error) {
      toast(error.message);
    } finally {
      writing = false;
      if (active()) enable();
    }
  }
  prev.onclick = () => pageAt(cursor - 1);
  next.onclick = () => pageAt(cursor + 1);
  number.onchange = () => pageAt(number.valueAsNumber);
  number.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      number.blur();
    }
  };
  field.oninput = () => {
    text.checked = !!field.value.trim();
    scan.hidden = text.checked;
    enable();
  };
  picture.onchange = text.onchange = enable;
  use.onclick = () => apply("draft");
  put.onclick = () => apply("canvas");
  if (save) save.onclick = () => apply("save");
  enable();
  try {
    task = await loadPdf(file || source.asset, controller.signal);
    pdf = await task.promise;
    if (!active()) return done;
    number.max = pdf.numPages;
    $("[data-total]", panel).textContent = "/ " + pdf.numPages;
    await pageAt(1);
  } catch (error) {
    if (active())
      show(
        error?.name === "PasswordException" ? "请先解锁 PDF，再重新选择。" : "无法读取 PDF，请确认文件完整。",
      );
  }
  return done;
}
