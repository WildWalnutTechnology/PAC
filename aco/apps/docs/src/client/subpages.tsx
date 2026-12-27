import { ui } from "./i18n.js";
// 子页面列表（飞书「使用子页面列表」）和 AI 生图（飞书「在文档中插入即梦AI」）。

import React, { useEffect, useState } from "react";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import type { Editor, Range } from "@tiptap/core";
import { createPacAppBridge } from "@t3tools/pac-app-sdk/browser";

import { api, type DocMeta } from "./api.js";
import { I } from "./icons.js";
import { promptDialog, relTime, toast, useEditable } from "./ui.js";
import { openDoc } from "./widgets2.js";
import type { MenuItem } from "./suggestion.js";

function docIdOf(editor: Editor): string {
  const ext = editor.extensionManager.extensions.find((e) => e.name === "privateComments");
  return String((ext?.options as any)?.docId ?? new URLSearchParams(location.search).get("doc") ?? "");
}

/** 文档树变化（新建、移动、删除、改名）时刷新：切回页面、每 15 秒，以及本组件自己新建之后。 */
function useChildren(docId: string) {
  const [list, setList] = useState<DocMeta[] | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () =>
      api.listDocs().then(
        (all) => live && setList(all.filter((d) => d.parentId === docId && !d.trashedAt && !d.versionOf).sort((a, b) => ((a as any).order ?? 0) - ((b as any).order ?? 0) || String(a.createdAt).localeCompare(String(b.createdAt)))),
        () => live && setList([]),
      );
    load();
    const timer = setInterval(load, 15000);
    const onVis = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [docId, tick]);
  return [list, () => setTick((t) => t + 1)] as const;
}

export function SubpagesView({ node, updateAttributes, editor, selected }: NodeViewProps) {
  const editable = useEditable(editor);
  const docId = docIdOf(editor);
  const [list, reload] = useChildren(docId);
  const view = node.attrs.view === "card" ? "card" : "list";
  const create = async () => {
    try {
      const d = await api.createDoc({ parentId: docId, title: "" });
      reload();
      openDoc(d.id);
    } catch (e) {
      toast(e instanceof Error ? e.message : ui("新建失败"), "error");
    }
  };
  return (
    <NodeViewWrapper className={`subpages-block ${selected ? "selected" : ""}`} data-subpages-block="">
      <div className="subpages-head" contentEditable={false}>
        <span className="subpages-title">
          <I.doc size={14} /> {node.attrs.title || ui("子页面")}
          {list && <span className="muted small"> · {list.length}</span>}
        </span>
        {editable && (
          <span className="subpages-tools">
            <button className={`btn small ${view === "list" ? "on" : ""}`} onClick={() => updateAttributes({ view: "list" })}>{ui("列表")}</button>
            <button className={`btn small ${view === "card" ? "on" : ""}`} onClick={() => updateAttributes({ view: "card" })}>{ui("卡片")}</button>
          </span>
        )}
      </div>
      <div className={`subpages-${view}`} contentEditable={false}>
        {list === null && <div className="muted small">{ui("加载中…")}</div>}
        {list?.length === 0 && <div className="muted small subpages-empty">{ui("还没有子页面")}</div>}
        {list?.map((d) => (
          <button key={d.id} className="subpages-item" onClick={() => openDoc(d.id)}>
            <span className="subpages-icon">{d.icon && !d.icon.startsWith("art:") ? d.icon : <I.doc size={view === "card" ? 22 : 15} />}</span>
            <span className="subpages-name">{d.title || ui("未命名文档")}</span>
            <span className="muted small subpages-time">{relTime(d.updatedAt)}</span>
          </button>
        ))}
        {editable && (
          <button className="subpages-item subpages-new" onClick={create}>
            <span className="subpages-icon"><I.plus size={14} /></span>
            <span className="subpages-name">{ui("新建子页面")}</span>
          </button>
        )}
      </div>
    </NodeViewWrapper>
  );
}

// ---------- AI 生图：交给 PAC 里的 Agent 生成图片，用 asset.upload 上传后插入到当前块下方 ----------

function currentBlockId(editor: Editor): string | null {
  const $from = editor.state.selection.$from;
  for (let d = $from.depth; d > 0; d--) {
    const id = $from.node(d).attrs?.["block-id"];
    if (id && d === 1) return String(id);
  }
  return ($from.depth >= 1 && $from.node(1).attrs?.["block-id"]) || null;
}

export async function aiImage(editor: Editor) {
  if (window.parent === window) return toast(ui("在 PAC 中打开文档后可用"));
  const prompt = (await promptDialog({ title: ui("AI 生图"), body: ui("描述想要的图片（例如：一只在雪地里奔跑的柴犬，水彩风格）"), placeholder: ui("输入图片描述"), ok: ui("生成") }))?.trim();
  if (!prompt) return;
  const docId = docIdOf(editor);
  let blockId = currentBlockId(editor);
  // 斜杠命令留下的空段：删掉它，图片插在上一块后面，而不是在空行下面
  const $from = editor.state.selection.$from;
  if ($from.depth >= 1) {
    const top = $from.node(1);
    if (top.type.name === "paragraph" && top.content.size === 0) {
      const start = $from.before(1);
      const prev = editor.state.doc.resolve(start).nodeBefore;
      if (prev?.attrs?.["block-id"]) {
        blockId = String(prev.attrs["block-id"]);
        editor.chain().deleteRange({ from: start, to: start + top.nodeSize }).run();
      }
    }
  }
  const host = createPacAppBridge({ appId: "pac.docs" });
  try {
    host.askAgent({
      target: docId,
      prompt:
        ui("请根据描述生成一张图片并插入文档（id {0}）：「{1}」。", docId, prompt.slice(0, 500)) +
        ui("生成后用 {0} 上传（图片存成文件后传 {1}）。", "asset.upload", "path") +
        (blockId ? ui("再用 {0} 把返回的 Markdown 插入到块 {1} 的下方。", "block.insert", blockId) : ui("再用 {0} 把返回的 Markdown 插入到文末。", "block.insert")) +
        ui("写入时带上 {0}。如果你没有生成图片的能力，就直接告诉我，不要插入占位内容。", "expectedRevision"),
    });
    toast(ui("已交给 Agent 生成图片"));
  } finally {
    host.dispose();
  }
}

type Run = (fn: (e: Editor) => void) => (editor: Editor, range: Range) => void;

export function subpagesItems(run: Run): MenuItem[] {
  return [
    {
      title: ui("子页面列表"),
      group: ui("小组件"),
      keywords: ["subpages", "children", "zymlb", "ziyemian", "子文档", "zwd", "子页面"],
      icon: <I.doc />,
      sub: ui("自动列出本文档的子文档"),
      command: run((e) => e.chain().insertContent({ type: "subpagesBlock" }).run()),
    },
    {
      title: ui("AI 生图"),
      group: ui("小组件"),
      keywords: ["image", "ai", "jimeng", "即梦", "jm", "shengtu", "生成图片", "aist", "画图"],
      icon: <I.sparkle />,
      sub: ui("描述画面，由 PAC Agent 生成并插入"),
      command: run((e) => aiImage(e)),
    },
  ];
}
