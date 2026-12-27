import { memberName, ui, uiLocale, listSeparator } from "./i18n.js";
// 飞书「插入多样内容」的节点视图：网页/嵌入、HTML 块、按钮、倒计时、投票、文本绘图（Mermaid）、音视频。

import React, { useEffect, useMemo, useRef, useState } from "react";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import type { Editor } from "@tiptap/core";

import { I } from "./icons.js";
import { Popover, toast, useEditable } from "./ui.js";
import { openExternalUrl } from "./io.js";

// ---------- 当前用户（投票用）----------

// 刚插入的块：光标就停在它后面。只对插入的人自动弹出设置，协作者收到同步时不弹。
function justInserted(editor: Editor, getPos: NodeViewProps["getPos"], size: number) {
  const pos = getPos();
  if (typeof pos !== "number" || !editor.isFocused) return false;
  const { from } = editor.state.selection;
  return from >= pos && from <= pos + size + 1;
}

function currentUser(editor: Editor): { id: string; label: string } {
  const caret = editor.extensionManager.extensions.find((e) => e.name === "collaborationCaret");
  const user = (caret?.options as any)?.user;
  return { id: String(user?.id ?? "local"), label: String(user?.name ?? ui("访客")) };
}

// ---------- 网页链接 → 嵌入地址 ----------

export interface EmbedTarget {
  src: string;
  provider: string;
  ratio?: number; // 宽高比固定的播放器（视频）
}

export function toEmbed(raw: string): EmbedTarget | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.replace(/^www\.|^m\./, "");
  const path = u.pathname;
  let m: RegExpMatchArray | null;
  if (host === "youtube.com" && u.searchParams.get("v")) {
    return { src: `https://www.youtube.com/embed/${encodeURIComponent(u.searchParams.get("v")!)}`, provider: "YouTube", ratio: 16 / 9 };
  }
  if (host === "youtu.be" && (m = path.match(/^\/([\w-]+)/))) {
    return { src: `https://www.youtube.com/embed/${m[1]}`, provider: "YouTube", ratio: 16 / 9 };
  }
  if (host === "bilibili.com" && (m = path.match(/\/video\/(BV\w+|av\d+)/i))) {
    const id = m[1];
    const q = /^av/i.test(id) ? `aid=${id.slice(2)}` : `bvid=${id}`;
    const p = u.searchParams.get("p");
    return { src: `https://player.bilibili.com/player.html?${q}${p ? `&p=${p}` : ""}&autoplay=0&high_quality=1`, provider: "哔哩哔哩", ratio: 16 / 9 };
  }
  if (host === "v.youku.com" && (m = path.match(/id_([\w=]+)\.html/))) {
    return { src: `https://player.youku.com/embed/${m[1]}`, provider: "优酷", ratio: 16 / 9 };
  }
  if (host === "douyin.com" && (m = path.match(/^\/video\/(\d+)/))) {
    return { src: `https://open.douyin.com/player/video?vid=${m[1]}&autoplay=0`, provider: "抖音", ratio: 9 / 16 };
  }
  if (host === "iqiyi.com" && /^\/v_\w+\.html/.test(path)) return { src: u.href, provider: "爱奇艺", ratio: 16 / 9 };
  if (host === "v.qq.com" && (m = path.match(/\/([\w]+)\.html$/))) {
    return { src: `https://v.qq.com/txp/iframe/player.html?vid=${m[1]}`, provider: "腾讯视频", ratio: 16 / 9 };
  }
  if (host === "vimeo.com" && (m = path.match(/^\/(\d+)/))) {
    return { src: `https://player.vimeo.com/video/${m[1]}`, provider: "Vimeo", ratio: 16 / 9 };
  }
  if (host === "loom.com" && (m = path.match(/^\/share\/(\w+)/))) {
    return { src: `https://www.loom.com/embed/${m[1]}`, provider: "Loom", ratio: 16 / 9 };
  }
  if (host === "figma.com" && /^\/(file|design|proto|board|slides)\//.test(path)) {
    return { src: `https://www.figma.com/embed?embed_host=share&url=${encodeURIComponent(u.href)}`, provider: "Figma" };
  }
  if (host === "codepen.io" && (m = path.match(/^\/([\w-]+)\/(?:pen|full|details)\/(\w+)/))) {
    return { src: `https://codepen.io/${m[1]}/embed/${m[2]}?default-tab=result`, provider: "CodePen" };
  }
  if (host === "code.juejin.cn" && (m = path.match(/^\/pen\/(\d+)/))) {
    return { src: `https://code.juejin.cn/embed/${m[1]}`, provider: "码上掘金" };
  }
  if (host === "canva.com" && /^\/design\//.test(path)) {
    const view = path.replace(/\/(edit|view)\/?$/, "/view");
    return { src: `https://www.canva.com${view}?embed`, provider: "Canva 可画" };
  }
  if (host === "airtable.com" && (m = path.match(/^\/(?:embed\/)?((?:app\w+\/)?shr\w+)/))) {
    return { src: `https://airtable.com/embed/${m[1]}`, provider: "Airtable" };
  }
  if (/(^|\.)(feishu\.cn|larksuite\.com)$/.test(host) && /^\/minutes\//.test(path)) return { src: u.href, provider: "飞书妙记", ratio: 16 / 9 };
  if (/(^|\.)(feishu\.cn|larksuite\.com)$/.test(host) && /^\/(share\/base\/form|survey|questionnaire)\//.test(path)) return { src: u.href, provider: "飞书问卷" };
  if (host === "wj.qq.com" || host === "wjx.cn" || host.endsWith(".wjx.cn")) return { src: u.href, provider: "问卷" };
  if (host === "modao.cc") return { src: u.href, provider: "墨刀" };
  if (host === "jinshuju.net" || host.endsWith(".jinshuju.net")) return { src: u.href, provider: "金数据" };
  if (host === "uri.amap.com" || host === "amap.com" || host === "ditu.amap.com") return { src: u.href, provider: "高德地图" };
  if (host === "map.baidu.com") return { src: u.href, provider: "百度地图" };
  if (host === "google.com" && path.startsWith("/maps")) {
    const q = u.searchParams.get("q") ?? decodeURIComponent(path.split("/place/")[1]?.split("/")[0] ?? "");
    if (q) return { src: `https://maps.google.com/maps?q=${encodeURIComponent(q)}&output=embed`, provider: "Google 地图" };
  }
  return { src: u.href, provider: host };
}

export const EMBED_EXAMPLES = [ui("哔哩哔哩"), "YouTube", ui("优酷"), "Figma", "CodePen", ui("Canva 可画"), "Airtable", ui("墨刀"), ui("地图")];

// ---------- 可拖动高度 ----------

function HeightHandle({ height, onChange, min = 120, max = 1600 }: { height: number; onChange: (h: number) => void; min?: number; max?: number }) {
  const [live, setLive] = useState<number | null>(null);
  return (
    <div
      className="embed-resize"
      title={ui("拖动调整高度")}
      onPointerDown={(e) => {
        e.preventDefault();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        const y0 = e.clientY;
        const box = el.previousElementSibling as HTMLElement | null;
        const move = (ev: PointerEvent) => {
          const next = Math.max(min, Math.min(max, Math.round(height + ev.clientY - y0)));
          setLive(next);
          if (box) box.style.height = `${next}px`;
        };
        const up = (ev: PointerEvent) => {
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", up);
          const next = Math.max(min, Math.min(max, Math.round(height + ev.clientY - y0)));
          setLive(null);
          onChange(next);
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up);
      }}
    >
      {live !== null && <span className="embed-resize-tip">{live}px</span>}
    </div>
  );
}

// ---------- 网页 / 嵌入 + HTML 块 ----------

export function EmbedBlockView({ node, updateAttributes, editor, selected, deleteNode }: NodeViewProps) {
  const { kind, url, html, title, height } = node.attrs as { kind: string; url: string; html: string; title: string; height: number };
  const editable = useEditable(editor);
  const [editing, setEditing] = useState(kind === "html" ? !html : !url);
  const [draft, setDraft] = useState(kind === "html" ? html : url);
  const target = useMemo(() => (kind === "web" ? toEmbed(url) : null), [kind, url]);
  useEffect(() => setDraft(kind === "html" ? html : url), [kind, html, url]);

  const save = () => {
    if (kind === "html") {
      updateAttributes({ html: draft });
      setEditing(false);
      return;
    }
    const t = toEmbed(draft);
    if (!t) {
      toast(ui("请输入以 http:// 或 https:// 开头的网址"), "error");
      return;
    }
    const nextTitle = title && url ? title : t.provider;
    updateAttributes({ url: draft.trim(), title: nextTitle, height: t.ratio ? Math.max(height, 400) : height });
    setEditing(false);
  };

  const frameHeight = height || 420;
  const srcDoc = kind === "html"
    ? `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}</style></head><body>${html}</body></html>`
    : "";

  return (
    <NodeViewWrapper className={`embed-block ${selected ? "selected" : ""}`} data-embed-block="">
      <div className="embed-head" contentEditable={false}>
        <span className="embed-kind">{kind === "html" ? <I.code size={14} /> : <I.link size={14} />}</span>
        <span className="embed-title">{kind === "html" ? ui("HTML 块") : title || target?.provider || ui("网页")}</span>
        <span className="embed-tools">
          {kind === "web" && url && (
            <a className="icon-btn small" href={url} target="_blank" rel="noreferrer" title={ui("在新窗口打开")}>
              <I.share size={14} />
            </a>
          )}
          {editable && (
            <button className="icon-btn small" title={kind === "html" ? ui("编辑 HTML") : ui("修改链接")} onClick={() => setEditing((v) => !v)}>
              <I.edit size={14} />
            </button>
          )}
          {editable && (
            <button className="icon-btn small" title={ui("删除")} onClick={() => deleteNode()}>
              <I.trash size={14} />
            </button>
          )}
        </span>
      </div>
      {editing && editable && (
        <div className="embed-editor" contentEditable={false}>
          {kind === "html" ? (
            <textarea
              autoFocus
              spellCheck={false}
              rows={8}
              placeholder={"<h1>Hello</h1>\n<script>…</script>"}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  save();
                }
              }}
            />
          ) : (
            <input
              autoFocus
              placeholder={!url && title ? ui("粘贴{0}链接", title) : ui("粘贴网页链接，支持视频、Figma、CodePen、地图等")}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  save();
                }
                if (e.key === "Escape" && url) setEditing(false);
              }}
            />
          )}
          <div className="embed-editor-foot">
            <span className="muted small">
              {kind === "html" ? ui("在隔离的沙箱中运行，⌘/Ctrl + Enter 保存") : ui("支持 {0} 等", EMBED_EXAMPLES.join(listSeparator))}
            </span>
            {(kind === "html" ? html : url) && (
              <button className="btn small" onClick={() => setEditing(false)}>{ui("取消")}</button>
            )}
            <button className="btn primary small" onClick={save}>{kind === "html" ? ui("运行") : ui("嵌入")}</button>
          </div>
        </div>
      )}
      {(kind === "html" ? html : target) ? (
        <>
          <div className="embed-frame" contentEditable={false} style={{ height: frameHeight }}>
            {kind === "html" ? (
              <iframe title={ui("HTML 块")} sandbox="allow-scripts allow-popups allow-forms allow-modals" srcDoc={srcDoc} />
            ) : (
              <iframe
                title={title || target!.provider}
                src={target!.src}
                loading="lazy"
                referrerPolicy="no-referrer-when-downgrade"
                sandbox="allow-scripts allow-same-origin allow-popups allow-forms allow-presentation"
                allow="fullscreen; picture-in-picture; clipboard-write; encrypted-media"
                allowFullScreen
              />
            )}
            {!selected && <div className="embed-shield" />}
          </div>
          {editable && <HeightHandle height={frameHeight} onChange={(h) => updateAttributes({ height: h })} />}
        </>
      ) : !editing ? (
        <div className="embed-empty" contentEditable={false}>
          {kind === "html" ? ui("HTML 块为空") : ui("未设置网页链接")}
        </div>
      ) : null}
    </NodeViewWrapper>
  );
}

// ---------- 按钮 ----------

// 飞书按钮的 16 色：上一排浅色底、下一排深色底。
const BUTTON_HUES: [string, string][] = [
  ["red", ui("红色")],
  ["orange", ui("橙色")],
  ["green", ui("绿色")],
  ["cyan", ui("青色")],
  ["blue", ui("蓝色")],
  ["pink", ui("粉色")],
  ["purple", ui("紫色")],
];
const BUTTON_COLORS: [string, string][][] = [
  [...BUTTON_HUES.map(([c, n]): [string, string] => [`l-${c}`, ui("浅{0}", n)]), ["l-gray", ui("浅灰色")]],
  [...BUTTON_HUES, ["dark", ui("黑色")]],
];
// 点击按钮后的操作（飞书「执行操作」）
export const BUTTON_ACTIONS: [string, string][] = [
  ["link", ui("打开超链接")],
  ["copy", ui("创建副本")],
  ["follow", ui("关注文档更新")],
];

function safeHref(url: string) {
  try {
    const u = new URL(url, document.baseURI);
    return ["http:", "https:", "mailto:"].includes(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
}

export function ButtonBlockView({ node, updateAttributes, editor, selected, getPos }: NodeViewProps) {
  const { text, url, color, align } = node.attrs as { text: string; url: string; color: string; align: string };
  const action = (node.attrs.action as string) || "link";
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [draft, setDraft] = useState({ text, url, action, color });
  const editable = useEditable(editor);
  const fresh = useRef(!url && (text === ui("按钮") || BUTTON_ACTIONS.some(([, n]) => n === text)));
  const btnRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (fresh.current && editable && btnRef.current && justInserted(editor, getPos, node.nodeSize)) {
      setAnchor(btnRef.current);
    }
    fresh.current = false;
  }, [editable]);
  useEffect(() => setDraft({ text, url, action, color }), [text, url, action, color, anchor]);
  const href = action === "link" && url ? safeHref(url) : null;
  const commit = () => {
    updateAttributes({ text: draft.text.trim() || ui("按钮"), url: draft.url.trim(), action: draft.action, color: draft.color });
    setAnchor(null);
  };
  // 创建副本 / 关注文档更新由文档页执行（同「⋯」菜单里的同名操作，受同样的权限限制）
  const run = () => {
    if (action === "link") {
      if (href) openExternalUrl(href);
      return;
    }
    window.dispatchEvent(new CustomEvent("pac-docs-button", { detail: { action } }));
  };
  const runnable = action !== "link" || !!href;
  return (
    <NodeViewWrapper className={`button-block ${selected ? "selected" : ""}`} data-button-block="" style={{ textAlign: align as any }}>
      <span className="button-block-inner" contentEditable={false}>
        <button
          ref={btnRef}
          className={`doc-button c-${color}`}
          data-action={action}
          title={href ?? (editable ? ui("设置按钮") : BUTTON_ACTIONS.find(([a]) => a === action)?.[1] ?? "")}
          onClick={(e) => {
            if (runnable && (!editable || e.metaKey || e.ctrlKey)) {
              run();
              return;
            }
            if (editable) setAnchor(e.currentTarget);
          }}
        >
          {text || ui("按钮")}
        </button>
        {editable && runnable && (
          <button className="icon-btn small button-open" title={href ? ui("打开链接") : ui("执行操作")} onClick={run}>
            <I.share size={13} />
          </button>
        )}
      </span>
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)}>
          <div className="widget-form">
            <label>
              {ui("按钮文字")}
              <input autoFocus value={draft.text} maxLength={40} onChange={(e) => setDraft({ ...draft, text: e.target.value })}
                onKeyDown={(e) => e.key === "Enter" && commit()} />
            </label>
            <div className="widget-form-col">
              <span>{ui("按钮颜色")}</span>
              <span className="button-swatches" data-testid="button-colors">
                {BUTTON_COLORS.map((row, r) => (
                  <span key={r} className="button-swatch-row">
                    {row.map(([c, name]) => (
                      <button key={c} title={name} data-color={c}
                        className={`doc-button-swatch c-${c} ${c === draft.color || (c === "blue" && draft.color === "primary") ? "on" : ""}`}
                        onClick={() => setDraft({ ...draft, color: c })} />
                    ))}
                  </span>
                ))}
              </span>
            </div>
            <label>
              {ui("执行操作")}
              <select data-testid="button-action" value={draft.action} onChange={(e) => {
                const next = e.target.value;
                // 按钮文字还是上一个操作的默认名时，跟着换成新操作的名字
                const auto = !draft.text.trim() || draft.text === ui("按钮") || BUTTON_ACTIONS.some(([, n]) => n === draft.text);
                setDraft({ ...draft, action: next, text: auto ? BUTTON_ACTIONS.find(([a]) => a === next)![1] : draft.text });
              }}>
                {BUTTON_ACTIONS.map(([a, n]) => <option key={a} value={a}>{n}</option>)}
              </select>
            </label>
            {draft.action === "link" && (
              <label>
                {ui("链接地址")}
                <input placeholder="https://" value={draft.url} onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                  onKeyDown={(e) => e.key === "Enter" && commit()} />
              </label>
            )}
            <div className="widget-form-row">
              <span>{ui("位置")}</span>
              <span className="seg">
                {([["left", ui("居左"), <I.alignLeft key="l" />], ["center", ui("居中"), <I.alignCenter key="c" />], ["right", ui("居右"), <I.alignRight key="r" />]] as const).map(([a, name, icon]) => (
                  <button key={a} title={name} className={align === a ? "on" : ""} onClick={() => updateAttributes({ align: a })}>{icon}</button>
                ))}
              </span>
            </div>
            <div className="widget-form-foot">
              <button className="btn small" onClick={() => setAnchor(null)}>{ui("取消")}</button>
              <button className="btn primary small" onClick={commit}>{ui("确定")}</button>
            </div>
          </div>
        </Popover>
      )}
    </NodeViewWrapper>
  );
}

// ---------- 倒计时 ----------

function toLocalInput(iso: string) {
  const d = iso ? new Date(iso) : new Date(Date.now() + 7 * 864e5);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function countdownParts(target: string, now = Date.now()) {
  const t = new Date(target).getTime();
  if (!target || Number.isNaN(t)) return null;
  let left = Math.max(0, Math.floor((t - now) / 1000));
  const days = Math.floor(left / 86400);
  left -= days * 86400;
  const hours = Math.floor(left / 3600);
  left -= hours * 3600;
  const minutes = Math.floor(left / 60);
  return { done: t <= now, days, hours, minutes, seconds: left - minutes * 60 };
}

export function CountdownBlockView({ node, updateAttributes, editor, selected, getPos }: NodeViewProps) {
  const { title, target } = node.attrs as { title: string; target: string };
  const [now, setNow] = useState(Date.now());
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [draft, setDraft] = useState({ title, target: toLocalInput(target) });
  const editable = useEditable(editor);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!target && editable && box.current && justInserted(editor, getPos, node.nodeSize)) setAnchor(box.current);
  }, []);
  useEffect(() => setDraft({ title, target: toLocalInput(target) }), [title, target, anchor]);
  const parts = countdownParts(target, now);
  const end = target ? new Date(target) : null;
  const commit = () => {
    const d = new Date(draft.target);
    if (Number.isNaN(d.getTime())) {
      toast(ui("请选择截止时间"), "error");
      return;
    }
    updateAttributes({ title: draft.title.trim(), target: d.toISOString() });
    setAnchor(null);
  };
  const cell = (n: number, unit: string) => (
    <span className="cd-cell"><b>{String(n).padStart(2, "0")}</b><i>{unit}</i></span>
  );
  return (
    <NodeViewWrapper className={`countdown-block ${selected ? "selected" : ""} ${parts?.done ? "done" : ""}`} data-countdown-block="">
      <div ref={box} className="countdown-inner" data-target={target} contentEditable={false}
        onClick={(e) => editable && setAnchor(e.currentTarget)} title={editable ? ui("设置倒计时") : undefined}>
        <div className="cd-title">{title || ui("倒计时")}</div>
        {parts ? (
          parts.done ? (
            <div className="cd-done">{ui("已结束")}</div>
          ) : (
            <div className="cd-clock">
              {cell(parts.days, ui("天"))}
              {cell(parts.hours, ui("时"))}
              {cell(parts.minutes, ui("分"))}
              {cell(parts.seconds, ui("秒"))}
            </div>
          )
        ) : (
          <div className="cd-done muted">{ui("点击设置截止时间")}</div>
        )}
        {end && !Number.isNaN(end.getTime()) && (
          <div className="cd-end">
            {ui("截止于 {0}", end.toLocaleString(uiLocale, { dateStyle: "medium", timeStyle: "short" }))}
          </div>
        )}
      </div>
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)}>
          <div className="widget-form">
            <label>
              {ui("标题")}
              <input autoFocus placeholder={ui("如：距离产品发布")} value={draft.title} maxLength={60}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })} onKeyDown={(e) => e.key === "Enter" && commit()} />
            </label>
            <label>
              {ui("截止时间")}
              <input type="datetime-local" value={draft.target} onChange={(e) => setDraft({ ...draft, target: e.target.value })} />
            </label>
            <div className="widget-form-foot">
              <button className="btn primary small" onClick={commit}>{ui("确定")}</button>
            </div>
          </div>
        </Popover>
      )}
    </NodeViewWrapper>
  );
}

// ---------- 投票 ----------

type PollOption = { id: string; text: string };
type Voter = { id: string; label: string };

const rid = () => Math.random().toString(36).slice(2, 8);

export function tallyPoll(options: PollOption[], votes: Record<string, Voter[]>) {
  const voters = new Set<string>();
  for (const o of options) for (const v of votes[o.id] ?? []) voters.add(v.id);
  const total = voters.size;
  return options.map((o) => {
    const list = votes[o.id] ?? [];
    return { ...o, count: list.length, voters: list, pct: total ? Math.round((list.length / total) * 100) : 0 };
  });
}

export function PollBlockView({ node, updateAttributes, editor, selected }: NodeViewProps) {
  const { title, options, votes, multi, anonymous, closed } = node.attrs as {
    title: string; options: PollOption[]; votes: Record<string, Voter[]>; multi: boolean; anonymous: boolean; closed: boolean;
  };
  const editable = useEditable(editor);
  const me = currentUser(editor);
  const [setup, setSetup] = useState(!options?.length);
  const [draft, setDraft] = useState<{ title: string; options: PollOption[]; multi: boolean; anonymous: boolean }>({
    title, options: options?.length ? options : [{ id: rid(), text: "" }, { id: rid(), text: "" }], multi, anonymous,
  });
  const rows = tallyPoll(options ?? [], votes ?? {});
  const mine = new Set(rows.filter((r) => r.voters.some((v) => v.id === me.id)).map((r) => r.id));
  const total = new Set(rows.flatMap((r) => r.voters.map((v) => v.id))).size;

  const vote = (id: string) => {
    if (closed) return;
    const next: Record<string, Voter[]> = {};
    for (const o of options) {
      const list = (votes?.[o.id] ?? []).filter((v) => v.id !== me.id);
      const picked = o.id === id ? !mine.has(id) : multi && mine.has(o.id);
      next[o.id] = picked ? [...list, me] : list;
    }
    updateAttributes({ votes: next });
  };
  const saveSetup = () => {
    const opts = draft.options.map((o) => ({ ...o, text: o.text.trim() })).filter((o) => o.text);
    if (opts.length < 2) {
      toast(ui("至少需要两个选项"), "error");
      return;
    }
    const keep: Record<string, Voter[]> = {};
    for (const o of opts) if (votes?.[o.id]) keep[o.id] = votes[o.id];
    updateAttributes({ title: draft.title.trim(), options: opts, votes: keep, multi: draft.multi, anonymous: draft.anonymous });
    setSetup(false);
  };

  return (
    <NodeViewWrapper className={`poll-block ${selected ? "selected" : ""}`} data-poll-block="">
      <div className="poll-inner" contentEditable={false}>
        {setup && editable ? (
          <div className="poll-setup">
            <input className="poll-title-input" autoFocus placeholder={ui("投票主题")} value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
            {draft.options.map((o, i) => (
              <div key={o.id} className="poll-option-edit">
                <input placeholder={ui("选项 {0}", i + 1)} value={o.text}
                  onChange={(e) => setDraft({ ...draft, options: draft.options.map((x) => (x.id === o.id ? { ...x, text: e.target.value } : x)) })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      setDraft({ ...draft, options: [...draft.options, { id: rid(), text: "" }] });
                    }
                  }} />
                {draft.options.length > 2 && (
                  <button className="icon-btn small" title={ui("删除选项")}
                    onClick={() => setDraft({ ...draft, options: draft.options.filter((x) => x.id !== o.id) })}>
                    <I.close size={12} />
                  </button>
                )}
              </div>
            ))}
            {draft.options.length < 20 && (
              <button className="link-btn" onClick={() => setDraft({ ...draft, options: [...draft.options, { id: rid(), text: "" }] })}>
                <I.plus size={12} /> {ui("添加选项")}
              </button>
            )}
            <div className="poll-setup-foot">
              <label><input type="checkbox" checked={draft.multi} onChange={(e) => setDraft({ ...draft, multi: e.target.checked })} /> {ui("允许多选")}</label>
              <label><input type="checkbox" checked={draft.anonymous} onChange={(e) => setDraft({ ...draft, anonymous: e.target.checked })} /> {ui("匿名投票")}</label>
              <span className="grow" />
              {options?.length > 0 && <button className="btn small" onClick={() => setSetup(false)}>{ui("取消")}</button>}
              <button className="btn primary small" onClick={saveSetup}>{ui("完成")}</button>
            </div>
          </div>
        ) : (
          <>
            <div className="poll-head">
              <span className="poll-title">{title || ui("投票")}</span>
              <span className="poll-tag">{multi ? ui("多选") : ui("单选")}{anonymous ? " " + ui("· 匿名") : ""}{closed ? " " + ui("· 已结束") : ""}</span>
              {editable && (
                <span className="poll-tools">
                  <button className="icon-btn small" title={ui("编辑投票")} onClick={() => {
                    setDraft({ title, options, multi, anonymous });
                    setSetup(true);
                  }}><I.edit size={13} /></button>
                  <button className="btn small" onClick={() => updateAttributes({ closed: !closed })}>{closed ? ui("重新开始") : ui("结束投票")}</button>
                </span>
              )}
            </div>
            <div className="poll-options">
              {rows.map((r) => (
                <button key={r.id} className={`poll-option ${mine.has(r.id) ? "on" : ""}`} disabled={closed} onClick={() => vote(r.id)}>
                  <span className="poll-bar" style={{ width: `${r.pct}%` }} />
                  <span className={`poll-check ${multi ? "multi" : ""}`}>{mine.has(r.id) && <I.check size={11} />}</span>
                  <span className="poll-text">{r.text}</span>
                  <span className="poll-count">{ui("{0} 票 · {1}%", r.count, r.pct)}</span>
                  {!anonymous && r.voters.length > 0 && (
                    <span className="poll-voters" title={r.voters.map(memberName).join(listSeparator)}>
                      {r.voters.length > 3
                        ? ui("{0}等 {1} 人", r.voters.slice(0, 3).map(memberName).join(listSeparator), r.voters.length)
                        : r.voters.map(memberName).join(listSeparator)}
                    </span>
                  )}
                </button>
              ))}
            </div>
            <div className="poll-foot muted small">{ui("{0} 人参与", total)}{closed ? " · " + ui("投票已结束") : mine.size ? " · " + ui("再次点击可取消") : ""}</div>
          </>
        )}
      </div>
    </NodeViewWrapper>
  );
}

// ---------- 文本绘图（Mermaid）----------

let mermaidLoad: Promise<any> | null = null;
let seq = 0;

function loadMermaid() {
  if (!mermaidLoad) {
    mermaidLoad = import("mermaid").then((m) => {
      const mermaid = m.default;
      const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
      mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "default", fontFamily: "inherit" });
      return mermaid;
    });
  }
  return mermaidLoad;
}

export function MermaidPreview({ code }: { code: string }) {
  const [svg, setSvg] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      if (!code.trim()) {
        setSvg("");
        setError(null);
        return;
      }
      try {
        const mermaid = await loadMermaid();
        await mermaid.parse(code);
        const out = await mermaid.render(`pac-mermaid-${++seq}`, code);
        if (live) {
          setSvg(out.svg);
          setError(null);
        }
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message.split("\n").slice(0, 3).join("\n") : String(e));
        document.querySelectorAll("[id^='dpac-mermaid-']").forEach((n) => n.remove());
      }
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [code]);
  if (error) return <pre className="mermaid-error">{ui("语法错误：{0}", error)}</pre>;
  if (!svg) return <div className="mermaid-empty muted">{ui("在上方输入 Mermaid 代码生成图表")}</div>;
  return <div className="mermaid-svg" dangerouslySetInnerHTML={{ __html: svg }} />;
}

export const DIAGRAM_SAMPLES = {
  flow: `flowchart TD
  A[${ui("开始")}] --> B{${ui("是否通过评审?")}}
  B -- ${ui("是")} --> C[${ui("发布上线")}]
  B -- ${ui("否")} --> D[${ui("修改方案")}]
  D --> B`,
  sequence: `sequenceDiagram
  participant U as ${ui("用户")}
  participant S as ${ui("服务端")}
  U->>S: ${ui("发起请求")}
  S-->>U: ${ui("返回结果")}`,
  class: `classDiagram
  class Doc["${ui("文档")}"] {
    +${ui("标题")}
    +${ui("正文")}
    +${ui("分享")}()
  }
  class Comment["${ui("评论")}"]
  Doc "1" --> "*" Comment`,
  gantt: `gantt
  title ${ui("项目计划")}
  dateFormat YYYY-MM-DD
  section ${ui("设计")}
  ${ui("需求评审")} :a1, 2026-01-05, 3d
  ${ui("交互设计")} :after a1, 5d
  section ${ui("开发")}
  ${ui("功能开发")} :2026-01-15, 10d`,
  timeline: `timeline
  title ${ui("产品里程碑")}
  2026 Q1 : ${ui("立项")} : ${ui("原型")}
  2026 Q2 : ${ui("内测")}
  2026 Q3 : ${ui("正式发布")}`,
};

// ---------- 音视频（附件卡片里内联播放）----------

export function mediaKind(name: string): "video" | "audio" | null {
  const ext = (name.split(".").pop() ?? "").toLowerCase();
  if (["mp4", "webm", "mov", "m4v", "ogv"].includes(ext)) return "video";
  if (["mp3", "wav", "m4a", "aac", "ogg", "oga", "flac"].includes(ext)) return "audio";
  return null;
}
