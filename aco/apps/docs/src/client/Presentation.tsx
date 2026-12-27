import { ui } from "./i18n.js";
// 演示模式（飞书「在文档中使用演示模式」）：把正文按一、二级标题切成一页页，全屏放映。
// 直接克隆编辑器里已经渲染好的 DOM（公式、图表、图片都已画好），不另外渲染一遍。

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";

import { I } from "./icons.js";
import type { DocMeta } from "./api.js";
import { coverStyle } from "./data.js";
import { countdownParts } from "./widgets.js";

// 克隆出来的倒计时不会自己走：每秒按 data-target 重算一次数字。
function tickCountdowns(host: HTMLElement) {
  host.querySelectorAll<HTMLElement>(".countdown-inner[data-target]").forEach((el) => {
    const parts = countdownParts(el.dataset.target ?? "");
    const clock = el.querySelector(".cd-clock");
    if (!parts || !clock) return;
    if (parts.done) {
      const done = document.createElement("div");
      done.className = "cd-done";
      done.textContent = ui("已结束");
      clock.replaceWith(done);
      return;
    }
    const cells = clock.querySelectorAll("b");
    [parts.days, parts.hours, parts.minutes, parts.seconds].forEach((n, i) => {
      if (cells[i]) cells[i].textContent = String(n).padStart(2, "0");
    });
  });
}

type Slide = { title: string; nodes: Element[] };

const SKIP = ".drag-handle, .block-handle, .collaboration-carets__caret, .ProseMirror-gapcursor, [data-board-block-ui]";

export function buildSlides(root: HTMLElement): Slide[] {
  const blocks = Array.from(root.children).filter((el) => !el.matches(SKIP));
  const level = (el: Element) => {
    const m = el.tagName.match(/^H([1-6])$/);
    return m ? Number(m[1]) : 0;
  };
  const levels = blocks.map(level).filter(Boolean);
  // 有一级/二级标题就按它们切，否则按最高的那级标题切。
  const cut = levels.length ? Math.max(2, Math.min(...levels)) : 0;
  const slides: Slide[] = [];
  let cur: Slide | null = null;
  for (const el of blocks) {
    const l = level(el);
    if (cut && l && l <= cut) {
      cur = { title: el.textContent?.trim() || ui("未命名文档"), nodes: [el] };
      slides.push(cur);
      continue;
    }
    if (!cur) {
      cur = { title: "", nodes: [] };
      slides.push(cur);
    }
    cur.nodes.push(el);
  }
  // 去掉只有空段落的页
  return slides.filter((s) => s.nodes.some((n) => (n.textContent ?? "").trim() || n.querySelector("img, svg, iframe, video, table, canvas")));
}

function cloneForShow(el: Element) {
  const c = el.cloneNode(true) as HTMLElement;
  c.removeAttribute("contenteditable");
  c.querySelectorAll("[contenteditable]").forEach((n) => n.removeAttribute("contenteditable"));
  c.querySelectorAll(`${SKIP}, .code-head button, .embed-tools, .embed-resize, .embed-shield, .callout-tools, .poll-tools, .file-actions`).forEach((n) => n.remove());
  return c;
}

export function Presentation({ editor, doc, onClose }: { editor: Editor; doc: DocMeta; onClose: () => void }) {
  const slides = useMemo(() => buildSlides(editor.view.dom as HTMLElement), [editor]);
  const total = slides.length + 1; // 第 0 页是封面
  const [page, setPage] = useState(0);
  const [mode, setMode] = useState<"slide" | "doc">("slide");
  const [dark, setDark] = useState(false);
  const [scale, setScale] = useState(1);
  const [tocOpen, setTocOpen] = useState(false);
  const [laser, setLaser] = useState(false);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [chrome, setChrome] = useState(true);
  const stage = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const docBody = useRef<HTMLDivElement>(null);
  const docWrap = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const go = useCallback((d: number) => setPage((p) => Math.max(0, Math.min(total - 1, p + d))), [total]);
  // 父组件每次渲染都会给新的 onClose，放进 ref，全屏只进一次。
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const close = useCallback(() => closeRef.current(), []);

  useEffect(() => {
    const el = stage.current;
    el?.requestFullscreen?.().catch(() => {});
    const onFs = () => {
      if (!document.fullscreenElement) close();
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => {
      document.removeEventListener("fullscreenchange", onFs);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, [close]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (mode === "slide") {
        if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(e.key)) {
          e.preventDefault();
          go(1);
        } else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(e.key)) {
          e.preventDefault();
          go(-1);
        } else if (e.key === "Home") setPage(0);
        else if (e.key === "End") setPage(total - 1);
      }
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === "g") setTocOpen((v) => !v);
        else if (k === "t") setDark((v) => !v);
        else if (k === "l") setLaser((v) => !v);
        else if (e.key === "=" || e.key === "+") setScale((s) => Math.min(1.4, Math.round((s + 0.1) * 10) / 10));
        else if (e.key === "-") setScale((s) => Math.max(0.8, Math.round((s - 0.1) * 10) / 10));
      }
      e.stopPropagation();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [go, close, total, mode]);

  useLayoutEffect(() => {
    if (mode === "slide") {
      const host = body.current;
      if (!host) return;
      host.replaceChildren();
      if (page > 0) for (const n of slides[page - 1].nodes) host.appendChild(cloneForShow(n));
      host.scrollTop = 0;
      tickCountdowns(host);
      const t = setInterval(() => tickCountdowns(host), 1000);
      return () => clearInterval(t);
    }
    const host = docBody.current;
    if (!host) return;
    host.replaceChildren();
    slides.forEach((s, i) => {
      const sec = document.createElement("section");
      sec.className = "present-doc-sec";
      sec.dataset.slide = String(i + 1);
      for (const n of s.nodes) sec.appendChild(cloneForShow(n));
      host.appendChild(sec);
    });
    tickCountdowns(host);
    const t = setInterval(() => tickCountdowns(host), 1000);
    return () => clearInterval(t);
  }, [mode, page, slides]);

  const jumpTo = (idx: number) => {
    if (mode === "slide") {
      setPage(idx);
    } else {
      const wrap = docWrap.current;
      if (!wrap) return;
      if (idx === 0) wrap.scrollTo({ top: 0, behavior: "smooth" });
      else wrap.querySelector(`[data-slide="${idx}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    setTocOpen(false);
  };

  const poke = (e?: React.MouseEvent) => {
    if (e && laser) setCursor({ x: e.clientX, y: e.clientY });
    setChrome(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setChrome(false), 2500);
  };
  useEffect(() => {
    poke();
    return () => clearTimeout(hideTimer.current);
  }, []);

  const cover = coverStyle(doc.cover, doc.coverY ?? 50);
  return (
    <div
      ref={stage}
      className={`present ${dark ? "dark" : ""} ${laser ? "laser-on" : ""} ${chrome ? "" : "hide-chrome"}`}
      style={{ "--present-scale": scale } as React.CSSProperties}
      onMouseMove={poke}
      onMouseLeave={() => setCursor(null)}
    >
      {tocOpen && (
        <aside className="present-toc" aria-label={ui("演示目录")}>
          <div className="present-toc-head">
            <span>{ui("目录")}</span>
            <button className="icon-btn small" title={ui("关闭目录")} onClick={() => setTocOpen(false)}><I.close size={14} /></button>
          </div>
          <div className="present-toc-list">
            <button className={mode === "slide" && page === 0 ? "on" : ""} onClick={() => jumpTo(0)}>
              {ui("封面 ·")} {doc.title || ui("未命名文档")}
            </button>
            {slides.map((s, i) => (
              <button key={i} className={mode === "slide" && page === i + 1 ? "on" : ""} onClick={() => jumpTo(i + 1)}>
                {i + 1}. {s.title || ui("第 {0} 页", i + 1)}
              </button>
            ))}
          </div>
        </aside>
      )}
      {mode === "slide" ? (
        page === 0 ? (
          <div className="present-cover" onClick={() => go(1)}>
            {cover && <div className="present-cover-art" style={cover} />}
            {doc.icon && <div className="present-icon">{doc.icon}</div>}
            <h1 className="present-title">{doc.title || ui("未命名文档")}</h1>
            <div className="present-sub">{ui("{0} 页 · 按 → 或空格开始", slides.length)}</div>
          </div>
        ) : (
          <div className="present-page">
            <div ref={body} className="present-body ProseMirror" />
          </div>
        )
      ) : (
        <div ref={docWrap} className="present-doc">
          <div className="present-doc-inner">
            <header className="present-doc-cover">
              {cover && <div className="present-cover-art" style={cover} />}
              {doc.icon && <div className="present-icon">{doc.icon}</div>}
              <h1 className="present-title">{doc.title || ui("未命名文档")}</h1>
            </header>
            <div ref={docBody} className="present-body ProseMirror" />
          </div>
        </div>
      )}
      {laser && cursor && <div className="present-laser" style={{ left: cursor.x, top: cursor.y }} />}
      <div className="present-bar">
        <span className="present-seg">
          <button className={`present-btn ${mode === "slide" ? "on" : ""}`} onClick={() => setMode("slide")}>{ui("幻灯片")}</button>
          <button className={`present-btn ${mode === "doc" ? "on" : ""}`} onClick={() => setMode("doc")}>{ui("文档")}</button>
        </span>
        {mode === "slide" && (
          <>
            <span className="present-sep" />
            <button className="present-btn" title={ui("上一页 ←")} disabled={page === 0} onClick={() => go(-1)}><I.chevronLeft size={16} /></button>
            <span className="present-count">{page + 1} / {total}</span>
            <button className="present-btn" title={ui("下一页 →")} disabled={page === total - 1} onClick={() => go(1)}><I.chevronRight size={16} /></button>
            <select className="present-jump" value={page} onChange={(e) => setPage(Number(e.target.value))}>
              <option value={0}>{ui("封面")}</option>
              {slides.map((s, i) => (
                <option key={i} value={i + 1}>{s.title || ui("第 {0} 页", i + 1)}</option>
              ))}
            </select>
          </>
        )}
        <span className="present-sep" />
        <button className={`present-btn ${tocOpen ? "on" : ""}`} title={ui("目录 G")} onClick={() => setTocOpen((v) => !v)}>{ui("目录")}</button>
        <button className={`present-btn ${dark ? "on" : ""}`} title={ui("深色模式 T")} onClick={() => setDark((v) => !v)}>{ui("深色")}</button>
        <button className="present-btn" title={ui("缩小字号 -")} disabled={scale <= 0.8} onClick={() => setScale((s) => Math.max(0.8, Math.round((s - 0.1) * 10) / 10))}>A-</button>
        <button className="present-btn" title={ui("放大字号 +")} disabled={scale >= 1.4} onClick={() => setScale((s) => Math.min(1.4, Math.round((s + 0.1) * 10) / 10))}>A+</button>
        <button className={`present-btn ${laser ? "on" : ""}`} title={ui("激光笔 L")} onClick={() => setLaser((v) => !v)}>{ui("激光笔")}</button>
        <span className="present-sep" />
        <button className="present-btn exit" title={ui("退出演示 Esc")} onClick={close}><I.close size={16} /> {ui("退出")}</button>
      </div>
      {mode === "slide" && <div className="present-progress" style={{ width: `${((page + 1) / total) * 100}%` }} />}
    </div>
  );
}
