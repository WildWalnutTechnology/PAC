import { ui } from "./i18n";
import { useMemo, useState } from "react";
import { I } from "./icons";

// 色阶可能为每个数值生成一种颜色。只渲染当前页，保留精确按色值查找和键盘操作。
const size = 24;
const text = (value: string) => value === "none" ? ui("无颜色") : value;

export function ColorChoices({ colors, selected, choose }: {
  colors: string[]; selected?: string; choose: (color: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState(() => Math.max(0, Math.floor(colors.indexOf(selected ?? "") / size)));
  const filtered = useMemo(() => {
    const find = query.trim().toLowerCase();
    return find && colors.length > size ? colors.filter((c) => text(c).toLowerCase().includes(find)) : colors;
  }, [query, colors]);
  const pages = Math.ceil(filtered.length / size);
  const page = Math.max(0, Math.min(pages - 1, current));
  return <>
    {colors.length > size && <div className="row-gap palette-pages">
      <input className="input" type="search" aria-label={ui("查找色值")} placeholder={ui("输入色值")} value={query}
        onChange={(e) => { setQuery(e.target.value); setCurrent(0); }} />
      <button className="icon-btn mini" aria-label={ui("上一页颜色")} disabled={!page} onClick={() => setCurrent(page - 1)}>
        <I.chevronDown size={14} style={{ transform: "rotate(90deg)" }} />
      </button>
      <span className="muted" role="status">{pages ? (page + 1) + " / " + pages : ui("无匹配")}</span>
      <button className="icon-btn mini" aria-label={ui("下一页颜色")} disabled={page + 1 >= pages} onClick={() => setCurrent(page + 1)}>
        <I.chevronDown size={14} style={{ transform: "rotate(-90deg)" }} />
      </button>
    </div>}
    <div className="row-gap palette-choices">
      {filtered.slice(page * size, (page + 1) * size).map((value) => <button key={value}
        aria-label={text(value)} title={text(value)} aria-pressed={value === selected}
        className={"swatch big" + (value === selected ? " active" : "") + (value === "none" ? " none" : "")}
        style={value === "none" ? undefined : { backgroundColor: value }} onClick={() => choose(value)} />)}
    </div>
  </>;
}
