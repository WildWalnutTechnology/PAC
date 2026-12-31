import { ui } from "./i18n.js";
// 编辑器里的自定义节点视图：高亮块、公式、附件、代码块。

import React, { useEffect, useMemo, useRef, useState } from "react";
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import "katex/dist/katex.min.css";

import { I } from "./icons.js";
import { Popover, toast } from "./ui.js";
import { mayCopy } from "./clipboard.js";
import { copyText, downloadAssetUrl, downloadUrl, openExternalUrl } from "./io.js";
import { CALLOUT_COLORS, CODE_LANGS, EMOJI_GROUPS } from "./data.js";
import { MermaidPreview, mediaKind } from "./widgets.js";
import { PlantUMLPreview } from "./plantuml.js";
import { convertMermaidBlockToBoard } from "./boardTools.js";

// ---------- 表情选择器（高亮块、文档图标共用）----------

const RECENT_EMOJI_KEY = "docs-recent-emoji";
const EMOJI_KEYWORDS: Record<string, string> = {
  "📄": ui("文档 文件 页面"),
  "📝": ui("笔记 记录 编辑"),
  "📌": ui("图钉 置顶 固定"),
  "📚": ui("书 图书馆 资料"),
  "📖": ui("书 阅读 手册"),
  "📊": ui("图表 数据 统计"),
  "💡": ui("想法 灵感 灯泡"),
  "🔥": ui("火 热门"),
  "⭐": ui("星 收藏"),
  "✅": ui("完成 对勾 成功"),
  "❗": ui("感叹 重要 警告"),
  "❓": ui("问号 问题 帮助"),
  "⚠️": ui("警告 注意 提示"),
  "🚀": ui("火箭 发布 启动"),
  "🎯": ui("目标 靶心"),
  "🏆": ui("奖杯 冠军 荣誉"),
  "😀": ui("笑 开心 笑脸"),
  "😂": ui("大笑 笑哭"),
  "🤔": ui("思考 疑问"),
  "🥳": ui("庆祝 派对"),
  "👍": ui("赞 点赞 好"),
  "❤️": ui("心 喜欢 爱"),
  "💻": ui("电脑 代码 开发"),
  "🔍": ui("搜索 查找 放大镜"),
  "🔒": ui("锁 权限 安全"),
  "🎉": ui("庆祝 礼花 派对"),
  "🌱": ui("发芽 成长 植物"),
  "🐱": ui("猫 宠物"),
  "🐶": ui("狗 宠物"),
  "🔔": ui("铃铛 通知 提醒"),
};

function readRecentEmojis(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_EMOJI_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string").slice(0, 10) : [];
  } catch {
    return [];
  }
}

export function EmojiPicker({
  onPick,
  onRemove,
}: {
  onPick: (e: string) => void;
  onRemove?: () => void;
}) {
  const [group, setGroup] = useState(0);
  const [q, setQ] = useState("");
  const [recent, setRecent] = useState<string[]>(readRecentEmojis);
  const pickEmoji = (emoji: string) => {
    const next = [emoji, ...recent.filter((x) => x !== emoji)].slice(0, 10);
    setRecent(next);
    try {
      localStorage.setItem(RECENT_EMOJI_KEY, JSON.stringify(next));
    } catch {}
    onPick(emoji);
  };
  const pickRandom = () => {
    const all = EMOJI_GROUPS.flatMap((g) => g.list);
    pickEmoji(all[Math.floor(Math.random() * all.length)]);
  };
  const term = q.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!term) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const g of EMOJI_GROUPS) {
      for (const emoji of g.list) {
        if (seen.has(emoji)) continue;
        const kw = EMOJI_KEYWORDS[emoji] ?? "";
        if (emoji.includes(term) || g.name.toLowerCase().includes(term) || kw.toLowerCase().includes(term)) {
          seen.add(emoji);
          out.push(emoji);
        }
      }
    }
    return out;
  }, [term]);
  const list = term ? filtered : EMOJI_GROUPS[group].list;
  return (
    <div className="emoji-picker">
      <div className="emoji-search-row">
        <div className="emoji-search-input">
          <I.search size={13} />
          <input placeholder={ui("搜索")} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <button type="button" className="btn small" title={ui("随机")} onClick={pickRandom}>
          {ui("随机")}
        </button>
        {onRemove && (
          <button type="button" className="btn small emoji-remove-btn" onClick={onRemove}>
            {ui("移除")}
          </button>
        )}
      </div>
      {!term && (
        <div className="emoji-picker-head">
          {EMOJI_GROUPS.map((g, i) => (
            <button key={g.name} className={i === group ? "on" : ""} onClick={() => setGroup(i)}>
              {g.name}
            </button>
          ))}
        </div>
      )}
      {!term && recent.length > 0 && (
        <>
          <div className="emoji-section-label">{ui("最近")}</div>
          <div className="emoji-grid emoji-recent">
            {recent.map((e, i) => (
              <button key={`recent-${e}-${i}`} onClick={() => pickEmoji(e)}>
                {e}
              </button>
            ))}
          </div>
        </>
      )}
      {!term && <div className="emoji-section-label">{EMOJI_GROUPS[group].name}</div>}
      <div className="emoji-grid">
        {list.length > 0 ? (
          list.map((e, i) => (
            <button key={`${e}-${i}`} onClick={() => pickEmoji(e)}>
              {e}
            </button>
          ))
        ) : (
          <div className="emoji-empty">{ui("未找到匹配图标")}</div>
        )}
      </div>
    </div>
  );
}

// ---------- 高亮块 ----------

const CALLOUT_NAMES: Record<string, string> = {
  yellow: ui("黄色"),
  orange: ui("橙色"),
  red: ui("红色"),
  green: ui("绿色"),
  blue: ui("蓝色"),
  purple: ui("紫色"),
  gray: ui("灰色"),
};

export function CalloutView({ node, updateAttributes, editor, getPos }: NodeViewProps) {
  const [emojiAnchor, setEmojiAnchor] = useState<HTMLElement | null>(null);
  const [colorAnchor, setColorAnchor] = useState<HTMLElement | null>(null);
  const emoji = node.attrs.emoji as string;
  return (
    <NodeViewWrapper data-callout="" data-color={node.attrs.color} data-emoji={emoji}>
      {emoji ? (
        <span className="callout-emoji" contentEditable={false}>
          <button
            type="button"
            className="callout-emoji-btn"
            onClick={(e) => setEmojiAnchor(e.currentTarget)}
            title={ui("更换图标")}
          >
            {emoji}
          </button>
        </span>
      ) : null}
      <NodeViewContent className="callout-body" />
      {editor.isEditable && (
        <span className="callout-tools" contentEditable={false}>
          <button type="button" title={ui("更换图标")} onClick={(e) => setEmojiAnchor(e.currentTarget)}>
            <I.smile size={13} />
          </button>
          <button type="button" title={ui("高亮块颜色")} onClick={(e) => setColorAnchor(e.currentTarget)}>
            <span className={`callout-dot c-${node.attrs.color}`} />
          </button>
          <button
            type="button"
            title={ui("取消高亮块")}
            onClick={() => {
              const pos = getPos();
              if (typeof pos !== "number") return;
              editor.chain().focus().setTextSelection(pos + 2).lift("callout").run();
            }}
          >
            <I.close size={12} />
          </button>
        </span>
      )}
      {emojiAnchor && (
        <Popover anchor={emojiAnchor} onClose={() => setEmojiAnchor(null)}>
          <EmojiPicker
            onPick={(e) => {
              updateAttributes({ emoji: e });
              setEmojiAnchor(null);
            }}
            onRemove={() => {
              updateAttributes({ emoji: "" });
              setEmojiAnchor(null);
            }}
          />
        </Popover>
      )}
      {colorAnchor && (
        <Popover anchor={colorAnchor} onClose={() => setColorAnchor(null)} placement="bottom-end">
          <div className="callout-colors">
            <div className="palette-title">{ui("背景颜色")}</div>
            <div className="callout-color-row">
              {CALLOUT_COLORS.map((c) => (
                <button
                  key={c}
                  title={CALLOUT_NAMES[c]}
                  className={`callout-swatch c-${c} ${node.attrs.color === c ? "on" : ""}`}
                  onClick={() => {
                    updateAttributes({ color: c });
                    setColorAnchor(null);
                  }}
                />
              ))}
            </div>
            {!emoji && (
              <button className="link-btn" onClick={() => { updateAttributes({ emoji: "💡" }); setColorAnchor(null); }}>
                {ui("添加图标")}
              </button>
            )}
          </div>
        </Popover>
      )}
    </NodeViewWrapper>
  );
}

// ---------- 公式 ----------

function Formula({ latex, display, inline }: { latex: string; display: boolean; inline?: boolean }) {
  const [katex, setKatex] = useState<typeof import("katex").default | null>(null);
  useEffect(() => {
    let live = true;
    void import("katex").then(({ default: renderer }) => {
      if (live) setKatex(renderer);
    }, () => { /* Keep the source visible if the renderer cannot load. */ });
    return () => { live = false; };
  }, []);
  return useMemo(() => {
    if (!katex) return <span>{latex}</span>;
    try {
      if (!latex) return <span>{ui("输入公式")}</span>;
      const html = katex.renderToString(latex, { displayMode: display, throwOnError: true });
      return <span dangerouslySetInnerHTML={{ __html: html }} />;
    } catch (e) {
      const message = e instanceof Error ? e.message.replace(/^KaTeX parse error: /, "") : String(e);
      return <span className="tex-error">{inline ? latex : message}</span>;
    }
  }, [katex, latex, display, inline]);
}

function TexEditor({
  latex,
  onSave,
  onCancel,
  display,
}: {
  latex: string;
  onSave: (v: string) => void;
  onCancel: () => void;
  display: boolean;
}) {
  const [v, setV] = useState(latex);
  return (
    <div className="tex-editor">
      <textarea
        autoFocus
        value={v}
        rows={display ? 3 : 1}
        placeholder={ui("输入 LaTeX，如 {0}", "E=mc^2")}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (!display || e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            onSave(v);
          }
          if (e.key === "Escape") onCancel();
        }}
      />
      <div className="tex-preview">
        <Formula latex={v} display={display} />
      </div>
      <div className="tex-actions">
        <span className="muted">{display ? "⌘/Ctrl + Enter 完成" : ui("Enter 完成")}</span>
        <button className="btn primary small" onClick={() => onSave(v)}>
          {ui("完成")}
        </button>
      </div>
    </div>
  );
}

export function MathBlockView({ node, updateAttributes, selected, editor, deleteNode }: NodeViewProps) {
  const latex = node.attrs.latex as string;
  const [editing, setEditing] = useState(!latex);
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
  return (
    <NodeViewWrapper className={`math-block ${selected ? "selected" : ""}`} data-math-block="">
      <div
        ref={setAnchor}
        className="math-render"
        contentEditable={false}
        onClick={() => editor.isEditable && setEditing(true)}
      >
        {latex ? (
          <Formula latex={latex} display />
        ) : (
          <span className="placeholder-text">
            <I.formula /> {ui("点击输入公式")}
          </span>
        )}
      </div>
      {editing && editor.isEditable && anchor && (
        <Popover anchor={anchor} onClose={() => { setEditing(false); if (!latex) deleteNode(); }}>
          <TexEditor
            latex={latex}
            display
            onSave={(v) => {
              setEditing(false);
              if (!v.trim()) deleteNode();
              else updateAttributes({ latex: v.trim() });
            }}
            onCancel={() => setEditing(false)}
          />
        </Popover>
      )}
    </NodeViewWrapper>
  );
}

export function MathInlineView({ node, updateAttributes, selected, editor, deleteNode }: NodeViewProps) {
  const latex = node.attrs.latex as string;
  const [editing, setEditing] = useState(!latex);
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null);
  return (
    <NodeViewWrapper as="span" className={`math-inline ${selected ? "selected" : ""}`} data-math-inline="">
      <span ref={setAnchor} contentEditable={false} onClick={() => editor.isEditable && setEditing(true)}>
        {latex ? (
          <Formula latex={latex} display={false} inline />
        ) : (
          <span className="placeholder-text">{ui("公式")}</span>
        )}
      </span>
      {editing && editor.isEditable && anchor && (
        <Popover anchor={anchor} onClose={() => { setEditing(false); if (!latex) deleteNode(); }}>
          <TexEditor
            latex={latex}
            display={false}
            onSave={(v) => {
              setEditing(false);
              if (!v.trim()) deleteNode();
              else updateAttributes({ latex: v.trim() });
            }}
            onCancel={() => setEditing(false)}
          />
        </Popover>
      )}
    </NodeViewWrapper>
  );
}

// ---------- 附件 ----------

export function fmtSize(n: number) {
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function fileKind(name: string) {
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  if (["pdf"].includes(ext)) return { label: "PDF", color: "#f54a45" };
  if (["doc", "docx"].includes(ext)) return { label: "W", color: "#3370ff" };
  if (["xls", "xlsx", "csv"].includes(ext)) return { label: "X", color: "#2ea121" };
  if (["ppt", "pptx", "key"].includes(ext)) return { label: "P", color: "#ff8800" };
  if (["zip", "rar", "7z", "gz", "tar"].includes(ext)) return { label: "ZIP", color: "#8f959e" };
  if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(ext)) return { label: "IMG", color: "#7f3bf5" };
  if (["mp4", "mov", "mp3", "wav"].includes(ext)) return { label: "▶", color: "#00a1c2" };
  return { label: ext.slice(0, 3).toUpperCase() || "F", color: "#646a73" };
}

export function FileBlockView({ node, selected }: NodeViewProps) {
  const { src, name, size } = node.attrs as { src: string; name: string; size: number };
  const kind = fileKind(name);
  const media = src ? mediaKind(name) : null;
  return (
    <NodeViewWrapper className={`file-card ${selected ? "selected" : ""} ${media ? `has-media media-${media}` : ""}`} data-file-block="">
      {media === "video" && (
        <div className="file-media" contentEditable={false}>
          <video src={src} controls preload="metadata" playsInline />
        </div>
      )}
      <div className="file-card-inner" contentEditable={false}>
        <span className="file-badge" style={{ background: kind.color }}>
          {kind.label}
        </span>
        <span className="file-meta">
          <span className="file-name">{name}</span>
          <span className="file-size">{fmtSize(size)}</span>
        </span>
        {media === "audio" && <audio className="file-audio" src={src} controls preload="metadata" />}
        <span className="file-actions">
          <button className="icon-btn" title={ui("预览")} onClick={() => openExternalUrl(new URL(src, document.baseURI).href)}>
            <I.find />
          </button>
          <button className="icon-btn" title={ui("下载")} onClick={() => void downloadUrl(downloadAssetUrl(src, name), name)}>
            <I.download />
          </button>
        </span>
      </div>
    </NodeViewWrapper>
  );
}

// ---------- 代码块：语言、自动换行、复制 ----------

export function CodeBlockView({ node, updateAttributes, editor, getPos }: NodeViewProps) {
  const [wrap, setWrap] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  // 文本绘图：Mermaid 代码块可在「代码 / 分屏 / 预览」之间切换，阅读时只看图。
  const [diagramMode, setDiagramMode] = useState<"code" | "split" | "preview">(() => (node.textContent.trim() ? "preview" : "split"));
  const [langAnchor, setLangAnchor] = useState<HTMLElement | null>(null);
  const [q, setQ] = useState("");
  const lang = (node.attrs.language as string) || "plaintext";
  const label = CODE_LANGS.find(([k]) => k === lang)?.[1] ?? lang;
  useEffect(() => setQ(""), [langAnchor]);
  const diagram = lang === "mermaid" || lang === "plantuml";
  const mode = diagram ? (editor.isEditable ? diagramMode : "preview") : "code";
  const [converting, setConverting] = useState(false);
  const lineCount = useMemo(() => Math.max(1, node.textContent.split("\n").length), [node.textContent]);
  const showGutter = !collapsed && !wrap && mode !== "preview";
  return (
    <NodeViewWrapper className={`code-block ${wrap ? "wrap" : ""} ${collapsed ? "collapsed" : ""} ${diagram ? `diagram diagram-${mode}` : ""}`}>
      <div className="code-head" contentEditable={false}>
        <span className="code-head-left">
          <button
            type="button"
            className="code-collapse"
            title={collapsed ? ui("展开代码块") : ui("收起代码块")}
            onClick={() => setCollapsed((c) => !c)}
          >
            <I.chevronDown size={12} className={collapsed ? "rot-90" : ""} />
          </button>
          <span className="code-caption">{ui("代码块")}{collapsed ? " " + ui("· {0} 行", lineCount) : ""}</span>
          <button
            className="code-lang"
            disabled={!editor.isEditable}
            onClick={(e) => setLangAnchor(e.currentTarget)}
          >
            {label} <I.chevronDown size={12} />
          </button>
        </span>
        <span className="code-head-right">
          {diagram && editor.isEditable && (
            <span className="seg diagram-seg">
              {([["code", ui("代码")], ["split", ui("分屏")], ["preview", ui("预览")]] as const).map(([k, v]) => (
                <button key={k} className={mode === k ? "on" : ""} onClick={() => setDiagramMode(k)}>{v}</button>
              ))}
            </span>
          )}
          {lang === "mermaid" && editor.isEditable && (
            <button
              className="code-tool"
              disabled={converting}
              title={ui("把流程图 / UML 图升级为可自由编辑的画板")}
              onClick={async () => {
                setConverting(true);
                try {
                  await convertMermaidBlockToBoard(editor, getPos as () => number | undefined, node);
                } finally {
                  setConverting(false);
                }
              }}
            >
              <I.board size={13} /> {converting ? ui("转换中…") : ui("转为画板")}
            </button>
          )}
          <button className={`code-tool ${wrap ? "on" : ""}`} onClick={() => setWrap((w) => !w)}>
            {ui("自动换行")}
          </button>
          <button
            className="code-tool"
            onClick={() => {
              if (!mayCopy(editor.view.dom)) return;
              void copyText(node.textContent).then((ok) =>
                toast(ok ? ui("已复制代码") : ui("复制失败"), ok ? "ok" : "error"),
              );
            }}
          >
            <I.copy size={13} /> {ui("复制")}
          </button>
        </span>
      </div>
      <div className={`code-body${showGutter ? " with-lines" : ""}`}>
        {showGutter && (
          <div className="code-lines" aria-hidden="true" contentEditable={false}>
            {Array.from({ length: lineCount }, (_, i) => (
              <span key={i}>{i + 1}</span>
            ))}
          </div>
        )}
        <pre>
          <NodeViewContent<"code"> as="code" className={`language-${lang}`} />
        </pre>
      </div>
      {diagram && !collapsed && mode !== "code" && (
        <div className="diagram-render" contentEditable={false}>
          {lang === "plantuml" ? <PlantUMLPreview code={node.textContent} /> : <MermaidPreview code={node.textContent} />}
        </div>
      )}
      {langAnchor && (
        <Popover anchor={langAnchor} onClose={() => setLangAnchor(null)}>
          <div className="lang-menu">
            <input autoFocus placeholder={ui("搜索语言")} value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="lang-list">
              {CODE_LANGS.filter(([k, v]) => !q || k.includes(q.toLowerCase()) || v.toLowerCase().includes(q.toLowerCase())).map(([k, v]) => (
                <button
                  key={k}
                  className={k === lang ? "on" : ""}
                  onClick={() => {
                    updateAttributes({ language: k === "plaintext" ? null : k });
                    setLangAnchor(null);
                  }}
                >
                  {v}
                  {k === lang && <I.check size={13} />}
                </button>
              ))}
            </div>
          </div>
        </Popover>
      )}
    </NodeViewWrapper>
  );
}
