import { ui } from "./i18n";
import { useLayoutEffect, useRef } from "react";
import { observeListEdges } from "./listEdges";
import { refName } from "../shared/formula.js";
import { searchText } from "../shared/search.js";
import { hitKey, type Hit, type Replace, type SearchSheet } from "./findReplace";
import { I } from "./icons";
import "./findResults.css";

const PAGE_SIZE = 30;

function matchedText(text: string, pattern: RegExp) {
  const result = pattern.exec(text);
  if (!result?.[0]) return text.slice(0, 120);
  const start = Math.max(0, result.index - 20);
  const end = result.index + result[0].length;
  return <>{start > 0 && "…"}{text.slice(start, result.index)}<mark>{result[0].slice(0, 100)}</mark>{text.slice(end, end + 100)}</>;
}

export function FindResults({ matches, index, sources, mode, pattern, go, change, exclude, setExclude }: {
  matches: Hit[]; index: number; sources: Map<string, SearchSheet>; mode: string; pattern: RegExp;
  go: (index: number) => void; change: Replace | null; exclude: Set<string>; setExclude: (value: Set<string>) => void;
}) {
  const page = Math.floor(index / PAGE_SIZE);
  const pages = Math.ceil(matches.length / PAGE_SIZE);
  const start = page * PAGE_SIZE;
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(false);
  useLayoutEffect(() => observeListEdges(list.current), []);
  useLayoutEffect(() => {
    const selected = list.current?.querySelector<HTMLButtonElement>('[aria-current="true"]');
    if (follow.current) selected?.focus({ preventScroll: true });
    follow.current = false;
    selected?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [index, matches, change]);
  const toggle = (key: string) => {
    const next = new Set(exclude);
    if (!next.delete(key)) next.add(key);
    setExclude(next);
  };
  return <div className="find-results">
    <div className="find-summary">
      <span>{change ? ui("替换预览") : ui("查找结果")} · {matches.length}</span>
      {change && exclude.size > 0 && <button className="link-btn" onClick={() => setExclude(new Set())}>{ui("恢复排除项 ({0})", exclude.size)}</button>}
      {pages > 1 && <div className="find-pages">
        <button className="icon-btn mini" aria-label={ui("上一页结果")} disabled={!page} onClick={() => go(start - PAGE_SIZE)}><I.chevronLeft size={13} /></button>
        <span>{page + 1} / {pages}</span>
        <button className="icon-btn mini" aria-label={ui("下一页结果")} disabled={page + 1 === pages} onClick={() => go(start + PAGE_SIZE)}><I.chevronRight size={13} /></button>
      </div>}
    </div>
    <div className="find-hits list-edges" ref={list} role="group" aria-label={ui("查找结果")} onKeyDown={(e) => {
      const to = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: matches.length - 1,
        PageUp: index - PAGE_SIZE, PageDown: index + PAGE_SIZE }[e.key];
      if (to === undefined || e.altKey || e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      const target = Math.max(0, Math.min(matches.length - 1, to));
      if (target !== index) { follow.current = true; go(target); }
    }}>
      {matches.slice(start, start + PAGE_SIZE).map((hit, i) => {
        const current = index === i + start;
        const { sheet, values } = sources.get(hit.sheetId)!;
        const ref = refName(hit.c, hit.r), key = hitKey(hit);
        const text = searchText(sheet, values, ref, mode);
        const preview = change?.(hit);
        const canPick = preview && (preview.invalid || !preview.reason);
        const excluded = exclude.has(key);
        return <div key={key} className="find-hit" data-active={current || undefined} data-excluded={excluded || undefined}>
          {preview && <span className="find-pick">{canPick &&
            <input type="checkbox" aria-label={ui("替换 {0} {1}", sheet.name, ref)} checked={!excluded}
              tabIndex={current ? 0 : -1} onChange={() => toggle(key)} />}
          </span>}
          <button className="find-jump" aria-label={ui("定位 {0} {1}", sheet.name, ref)} aria-current={current}
            tabIndex={current ? 0 : -1} onClick={() => go(i + start)}>
            <span className="find-address" title={sheet.name}><span>{sheet.name}</span><b>{ref}</b></span>
            <span className="find-sample">
              <span title={text.slice(0, 1024)}>{matchedText(text, pattern)}</span>
              {preview && (preview.reason ?
                <span className={preview.invalid ? "find-error" : "find-skip"}>{ui(preview.reason)}</span> :
                <span className="find-next" title={preview.next?.slice(0, 1024)}>→ {preview.next?.slice(0, 120) || ui("清空内容")}</span>)}
            </span>
          </button>
        </div>;
      })}
    </div>
  </div>;
}
