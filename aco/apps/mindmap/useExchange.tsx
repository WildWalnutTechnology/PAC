import { ui } from "./i18n.js";
import React, { useRef, useState } from "react";
import { branchData, readBranch } from "./io.js";
import { exportMap, outlineDrawing } from "./Drawing.js";
import { exportText, exportXMind, fileError, ImportDialog, outlineFileTypes, PasteDialog, readMapFile, type ImportFile } from "./Exchange.js";
import { remapRelations, topicIndex } from "./relations.js";
import { copyPicture, PictureViewer, readPicture } from "./Pictures.js";
import { asBranch, asRoot, insert, label, locate, type Topic } from "./model.js";
import type { MindHost } from "./MindEditor.js";
import type { useTopics } from "./useTopics.js";
import type { Popup } from "./Controls.js";
import type { Anchor } from "./ui.js";

type Input = { root: Topic; targetId: string; data?: ImportFile };
export function useExchange({ host, root, topics, readOnly, list, dark, fullSvg, focus, fit, popup, close, show }: {
  host: MindHost; root: Topic; topics: ReturnType<typeof useTopics>; readOnly: boolean; list: boolean;
  dark: boolean; fullSvg: () => SVGSVGElement | null; focus: () => void; fit: () => void;
  popup: Popup | null; close: () => void; show: (popup: Popup) => void;
}) {
  const { toast } = host;
  const { branch, selected } = topics;
  const target = selected?.item ?? branch;
  const [viewer, view] = useState("");
  const [incoming, preview] = useState<Input>();
  const picture = viewer ? locate(root, viewer)?.node : undefined;
  const file = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const pictureFile = useRef<HTMLInputElement>(null);
  const pending = useRef<Topic | undefined>(undefined);

  function choosePicture(item: Topic) {
    pending.current = item;
    pictureFile.current?.click();
  }
  async function addPicture(item: Topic, source: File) {
    if (readOnly) return;
    try {
      const next = await readPicture(source);
      if (topics.updateNote(item, { picture: next }, (note) => note.picture?.src === item.pacNote?.picture?.src)) {
        topics.setActive(item.id);
        focus();
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : ui("图片读取失败"), "error");
    }
  }

  function removeImage(item: Topic) {
    if (readOnly) return;
    topics.updateNote(item, { picture: undefined }, (note) => note.picture?.src === item.pacNote?.picture?.src);
    view("");
    focus();
  }
  async function copyImage(item: Topic, cut = false) {
    if (!item.pacNote?.picture || host.allowCopy?.() === false) return;
    try {
      await copyPicture(item.pacNote.picture.src);
      if (cut) removeImage(item);
      else toast(ui("已复制图片"));
    } catch { toast(ui("无法写入图片，请检查剪贴板权限"), "error"); }
  }

  function clipboard(e: React.ClipboardEvent, cut: boolean) {
    e.preventDefault();
    e.stopPropagation();
    const batch = topics.multi.current;
    if ((cut && (readOnly || (batch ? !batch.movable : !selected?.parent))) || host.allowCopy?.() === false) return;
    const data = topics.multi.data(list) ?? branchData(target, list);
    try {
      for (const [mime, value] of Object.entries(data)) e.clipboardData.setData(mime, value);
      if (cut) {
        if (batch) topics.multi.erase(batch);
        else topics.erase(target);
      }
    } catch {
      toast(ui("复制失败，已保留原内容"), "error");
    }
  }

  function paste(e: React.ClipboardEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (readOnly) return;
    if (topics.multi.current) return toast(ui("请先选择一个要粘贴到的主题"), "info");
    const image = Array.from(e.clipboardData.files).find((f) => f.type.startsWith("image/"));
    if (image) return void addPicture(target, image);
    const { text, raw } = readBranch(e.clipboardData);
    topics.paste(target, text, raw);
  }

  async function pasteFromMenu(item: Topic, anchor: Anchor) {
    try {
      // A plain readText() loses branch metadata. The manual paste event
      // below can still carry the original clipboard types.
      if (navigator.clipboard?.read) {
        const data = new DataTransfer();
        for (const part of await navigator.clipboard.read()) {
          if (part.types.includes("image/png")) {
            const blob = await part.getType("image/png");
            await addPicture(item, new File([blob], ui("粘贴图片") + ".png", { type: blob.type }));
            return;
          }
          for (const text of ["text/plain", "text/html"]) {
            if (part.types.includes(text)) data.setData(text, await (await part.getType(text)).text());
          }
        }
        const { text, raw } = readBranch(data);
        if (text.trim()) return topics.paste(item, text, raw);
      }
    } catch { /* The embedding window may not have read permission. */ }
    show({ name: "paste", anchor });
  }

  async function readFile(source: File, item: Topic) {
    if (readOnly) return;
    const current = ++request.current;
    try {
      const data = await readMapFile(source);
      if (current === request.current) preview({ root, targetId: item.id, data });
    } catch (error) {
      if (current !== request.current) return;
      toast(fileError(error), "error");
    }
  }

  function saveImport(data: Topic, destination: string | null) {
    if (!incoming || readOnly) return;
    const saved = host.history.apply((current) => {
      // Use the destination the user saw. A late deletion must never redirect
      // an in-flight click to the root.
      if (destination !== null) {
        const next = insert(current, destination, [asBranch(data)]);
        if (next === current) toast(ui("原主题已被删除，请重新选择添加位置"), "info");
        return next;
      }
      if (JSON.stringify(current) !== JSON.stringify(incoming.root)) {
        toast(ui("导图已在别处更新，请重新导入后再替换"), "info");
        return current;
      }
      const replacement = structuredClone(data);
      const ids = new Map(Array.from(topicIndex(data).keys(), (id) => [id, id]));
      ids.set(data.id, current.id);
      replacement.id = current.id;
      remapRelations([replacement], ids);
      return { ...replacement, type: current.type, points: current.points, pacView: current.pacView };
    });
    if (saved) {
      preview(undefined);
      if (destination === null) topics.zoomInto(root);
      else topics.reveal(data.id);
      fit();
      focus();
    }
  }

  function save(format: "mm" | "xmind" | "opml" | "md" | "png" | "svg" | "outline") {
    if (host.allowExport?.() === false) return;
    if (format === "mm" || format === "md" || format === "opml" || format === "xmind") {
      const current = branch === root ? root : asRoot(branch, {
        layout: root.layout, pacTheme: root.pacTheme, pacShape: root.pacShape, branchShape: root.branchShape,
      });
      if (format === "xmind") void exportXMind(current, toast, host.allowExport);
      else exportText(current, format, toast);
    } else if (format === "outline") {
      void exportMap(outlineDrawing(topics.scene, dark), ui("{0}-大纲", label(branch)), "png", dark, toast)
        .catch(() => toast(ui("导出大纲图片失败"), "error"));
    } else {
      const svg = fullSvg();
      if (svg) void exportMap(svg, label(branch), format, dark, toast)
        .catch(() => toast(ui("导出失败，请重试"), "error"));
    }
  }

  function drop(e: React.DragEvent) {
    if (readOnly || !e.dataTransfer.files.length) return;
    const source = e.dataTransfer.files[0];
    e.preventDefault();
    e.stopPropagation();
    const box = (e.target as Element).closest<HTMLElement>("[data-topic-id]");
    const item = topics.scene.byId.get(box?.dataset.topicId ?? "")?.item ?? target;
    if (source.type.startsWith("image/")) void addPicture(item, source);
    else if (/\.(mm|xmind|opml|md|txt|markdown)$/i.test(source.name)) void readFile(source, item);
    else toast(ui("仅支持图片、XMind、FreeMind、OPML、Markdown 或纯文本大纲"), "info");
  }

  const inputs = <>
    {!readOnly && <>
      <input hidden ref={file} type="file" aria-label={ui("导入思维笔记文件")} accept={outlineFileTypes} onChange={(e) => {
        if (e.target.files?.length) void readFile(e.target.files[0], pending.current ?? target);
        e.target.value = "";
      }} />
      <input hidden ref={pictureFile} type="file" aria-label={ui("选择主题图片")} accept="image/jpeg,image/png,image/gif,image/webp" onChange={(e) => {
        if (e.target.files?.length) void addPicture(pending.current ?? target, e.target.files[0]);
        e.target.value = "";
      }} />
      {incoming && <ImportDialog file={incoming.data} original={incoming.root} current={root} targetId={incoming.targetId}
        close={() => { preview(undefined); focus(); }} save={saveImport} />}
      {popup?.name === "paste" && <PasteDialog anchor={popup.anchor} close={close}
        paste={(text, raw) => topics.paste(target, text, raw)} />}
    </>}
    {picture?.pacNote?.picture && <PictureViewer item={picture} close={() => { view(""); focus(); }}
      toast={toast} allowCopy={host.allowCopy} remove={readOnly ? undefined : () => removeImage(picture)} />}
  </>;
  return {
    save, inputs, choosePicture, addPicture, removeImage, copyImage, view, drop, clipboard, paste, pasteFromMenu,
    copy(item: Topic, cut = false) { if (host.allowCopy?.() !== false) void topics.copy(item, list, cut); },
    outline(item: Topic) { if (host.allowCopy?.() !== false) void topics.copyOutline(item); },
    templates() { request.current++; preview({ root, targetId: target.id }); },
    openFile() { pending.current = target; file.current?.click(); },
  };
}
