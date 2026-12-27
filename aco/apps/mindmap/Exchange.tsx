import { ui } from "./i18n.js";
import React, { useMemo, useState } from "react";
import { decodeText, importText, toFreeMind, toMarkdown, toOPML } from "./formats.js";
import { readBranch, safeFilename, triggerBlobDownload } from "./io.js";
import type { ImportSheet } from "./portable.js";
import { asBranch, asRoot, child, label, limits, locate, withinBudget, type Topic } from "./model.js";
import { Dialog, Popover, type Anchor, type Notice } from "./ui.js";
import { I } from "./icons.js";
import { readPicture } from "./Pictures.js";
import { Tool } from "./Controls.js";

export const templates = [
  { name: "空白笔记", make: () => asRoot(child(ui("中心主题"))) },
  { name: "项目计划", make: () => importText(
    `# ${ui("项目计划")}
- ${ui("目标")}
  - ${ui("用户需求")}
  - ${ui("验收标准")}
- ${ui("里程碑")}
  - ${ui("方案评审")}
  - ${ui("开发与验证")}
  - ${ui("发布")}
- ${ui("分工")}
  - ${ui("负责人")}
  - ${ui("依赖团队")}
- ${ui("风险与预案")}`, ui("计划") + ".md") },
  { name: "会议纪要", make: () => importText(
    `# ${ui("会议纪要")}
- ${ui("参会人")}
- ${ui("议题")}
  - ${ui("当前进展")}
  - ${ui("需要讨论的问题")}
- ${ui("已确认的决策")}
- ${ui("后续行动")}
  - ${ui("负责人和截止时间")}`, ui("会议") + ".md") },
  { name: "读书笔记", make: () => importText(
    `# ${ui("书名")}
- ${ui("核心观点")}
  - ${ui("作者的结论")}
  - ${ui("支撑证据")}
- ${ui("章节摘录")}
  - ${ui("第一章")}
  - ${ui("第二章")}
- ${ui("我的思考")}
  - ${ui("疑问")}
  - ${ui("可以尝试的做法")}`, ui("阅读") + ".md") },
  { name: "问题分析", make: () => importText(
    `# ${ui("待解决的问题")}
- ${ui("现象与影响")}
- ${ui("可能原因")}
  - ${ui("已有线索")}
  - ${ui("待验证的假设")}
- ${ui("解决方案")}
  - ${ui("收益")}
  - ${ui("代价")}
- ${ui("跟进和复盘")}`, ui("分析") + ".md") },
];

const formats = {
  mm: { encode: toFreeMind, mime: "application/x-freemind", name: "FreeMind 文件" },
  opml: { encode: toOPML, mime: "text/x-opml", name: "OPML 大纲" },
  md: { encode: toMarkdown, mime: "text/markdown", name: "Markdown 大纲" },
};
export function exportText(item: Topic, format: keyof typeof formats, toast: Notice) {
  const { encode, mime, name } = formats[format];
  const blob = new Blob([encode(item)], { type: mime + ";charset=utf-8" });
  if (blob.size > limits.file) return toast(ui("文件超过 5 MB，请聚焦较小的分支后再导出"), "info");
  triggerBlobDownload(blob, safeFilename(label(item)) + "." + format);
  toast(ui("已开始下载 {0}", ui(name)));
}

export async function exportXMind(item: Topic, toast: Notice, allow?: () => boolean) {
  try {
    const [{ toXMind }, { zipSync }] = await Promise.all([import("./xmind-output.js"), import("fflate")]);
    if (allow?.() === false) return;
    const blob = new Blob([toXMind(item, zipSync)], { type: "application/vnd.xmind.workbook" });
    triggerBlobDownload(blob, safeFilename(label(item)) + ".xmind");
    toast(ui("已开始下载 XMind 文件"));
  } catch (error) {
    toast(error instanceof Error ? error.message : ui("导出 XMind 失败"), "error");
  }
}

export type ImportFile = { name: string; sheets: ImportSheet[] };
export const mapFileTypes = ".xmind,.mm,.opml";
export const outlineFileTypes = mapFileTypes + ",.md,.markdown,.txt";

export async function readMapFile(source: File): Promise<ImportFile> {
  if (source.size > limits.file) throw new Error(ui("文件超过 5 MB"));
  if (!/\.(xmind|mm|opml|md|markdown|txt)$/i.test(source.name)) throw new Error(ui("请选择思维导图或大纲文件"));
  const name = source.name.replace(/\.[^.]+$/, "").slice(0, limits.title);
  if (/\.xmind$/i.test(source.name)) {
    const [{ fromXMind }, { unzipSync }, bytes] = await Promise.all([
      import("./xmind.js"), import("fflate"), source.arrayBuffer(),
    ]);
    return { name, sheets: await fromXMind(new Uint8Array(bytes), unzipSync, readPicture) };
  }
  const { text, warning } = decodeText(new Uint8Array(await source.arrayBuffer()), /\.(mm|opml)$/i.test(source.name));
  return { name, sheets: [{ name, root: importText(text, source.name), warnings: warning ? [warning] : [] }] };
}

export function fileError(error: unknown) {
  return error instanceof Error && !(error instanceof SyntaxError) ? error.message : ui("文件格式有误，请检查后重新导入");
}

function combine(file?: ImportFile): ImportSheet | undefined {
  if (!file || file.sheets.length < 2) return;
  const root = asRoot(child(file.name || ui("思维导图"), file.sheets.map((s) => asBranch(s.root))));
  if (!withinBudget(root)) return;
  return {
    root, name: ui("全部工作表（合并为一张导图）"),
    warnings: Array.from(new Set(file.sheets.flatMap((s) => s.warnings ?? []))),
  };
}

function stats(data: Topic) {
  let topics = 0, notes = 0, pictures = 0, edges = 0;
  function visit(item: Topic) {
    topics++;
    if (item.pacNote?.description) notes++;
    if (item.pacNote?.picture) pictures++;
    edges += item.pacRelations?.length ?? 0;
    item.children.forEach(visit);
  }
  visit(data);
  return [ui("{0} 个主题", topics), notes && ui("{0} 条描述", notes), pictures && ui("{0} 张图片", pictures), edges && ui("{0} 条关联线", edges)]
    .filter(Boolean).join(" · ");
}

export function ImportPreview({ file, children, busy }: {
  file?: ImportFile; busy?: boolean; children: (root: Topic) => React.ReactNode;
}) {
  const [template, select] = useState(0);
  const [index, choose] = useState(0);
  const merged = useMemo(() => combine(file), [file]);
  const sheet = index === -1 ? merged : file?.sheets[index];
  const data = useMemo(() => sheet?.root ?? templates[template].make(), [template, sheet]);
  const details = useMemo(() => stats(data), [data]);
  return <>
    {!file && <div className="mm-template">
      {templates.map((t, i) => <button type="button" key={t.name} aria-pressed={template === i} onClick={() => select(i)}>{ui(t.name)}</button>)}
    </div>}
    {file && file.sheets.length > 1 && <label className="mm-sheets">
      <span>{ui("工作表")}</span>
      <select aria-label={ui("选择工作表")} disabled={busy} value={index} onChange={(e) => choose(Number(e.target.value))}>
        {file.sheets.map((s, i) => <option key={i} value={i}>{i + 1}. {s.name.slice(0, 100)}</option>)}
        {merged && <option value={-1}>{merged.name}</option>}
      </select>
    </label>}
    <div className="mm-preview" aria-live="polite" key={data.id}>
      <strong>{label(data)}</strong>
      <span>{ui("共 {0}", details)}</span>
      {data.children.slice(0, 8).map((node) => <div key={node.id}>{label(node)}</div>)}
      {data.children.length > 8 && <span>…</span>}
    </div>
    {!!sheet?.warnings?.length && <p role="status">{sheet.warnings.join("。")}。</p>}
    {children(data)}
  </>;
}

export function ImportDialog({ file, original, current, targetId, close, save }: {
  file?: ImportFile; original: Topic; current: Topic; targetId: string;
  close: () => void; save: (imported: Topic, destination: string | null) => void;
}) {
  const title = file ? ui("导入思维笔记") : ui("使用模板");
  const target = useMemo(() => locate(current, targetId)?.node, [current, targetId]);
  const changed = useMemo(() => current !== original && JSON.stringify(current) !== JSON.stringify(original),
    [current, original]);
  const destination = target ?? current;
  const name = label(destination).slice(0, 35);
  return <Dialog title={title} close={close} className="mm-import">
    <div className="mm-dialog-head"><strong>{title}</strong><Tool name={ui("关闭")} icon={<I.close />} onClick={close} /></div>
    <ImportPreview file={file}>{(data) => <>
      <p role="status">{!target
        ? <>{ui("原主题已被删除。可以改为添加到中心主题「{0}」下。", name)}</>
        : changed
          ? <>{ui("导图已更新，仍可添加到「{0}」下。如需替换整图，请重新打开预览。", name)}</>
          : <>{ui("可添加到「{0}」下，或替换整张导图。替换后可以撤销。", name)}</>}</p>
      <div className="mm-dialog-actions">
        <button type="button" onClick={close}>{ui("取消")}</button>
        <button type="button" disabled={changed} onClick={() => save(data, null)}>{ui("替换整图")}</button>
        <button key={destination.id} type="button" className="mm-primary" onClick={() => save(data, destination.id)}>
          {target ? ui("添加为分支") : ui("添加到中心主题")}
        </button>
      </div>
    </>}</ImportPreview>
  </Dialog>;
}

export function PasteDialog({ anchor, close, paste }: {
  anchor: Anchor; close: () => void; paste: (text: string, raw: string) => void;
}) {
  const [text, setText] = useState("");
  const raw = React.useRef("");
  return <Popover anchor={anchor} onClose={close}>
    <div className="mm-details">
      <label>{ui("粘贴大纲")}
        <textarea aria-label={ui("粘贴大纲")} autoFocus rows={6} placeholder={ui("每行一个主题，用 Tab 或空格缩进")} value={text}
          onPaste={(e) => { raw.current = readBranch(e.clipboardData).raw; }}
          onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="mm-dialog-actions">
        <button type="button" onClick={close}>{ui("取消")}</button>
        <button type="button" className="mm-primary" disabled={!text.trim()} onClick={() => { close(); paste(text, raw.current); }}>{ui("添加为分支")}</button>
      </div>
    </div>
  </Popover>;
}
