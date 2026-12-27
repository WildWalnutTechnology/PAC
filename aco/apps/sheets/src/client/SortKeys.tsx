import { ui } from "./i18n";
import { useMemo } from "react";
import { indexToCol, refName } from "../shared/formula.js";
import { validationAt } from "../shared/model.js";
import { eachPresent } from "../shared/rows.js";
import { ColorChoices } from "./ColorChoices";
import { I } from "./icons";
import type { Ctx, SortKey } from "./commands";
import type { Rect } from "./types";

function colorsIn(ctx: Ctx, bounds: Rect, col: number, header: boolean, kind: "bg" | "fc") {
  const colors = new Set<string>();
  const start = bounds.r0 + Number(header);
  let count = 0;
  const take = (ref: string) => {
    const color = ctx.layout.colorAt(ref)?.[kind];
    if (color && /^#[0-9a-f]{6}$/i.test(color)) {
      colors.add(color.toLowerCase());
      count++;
    }
  };
  if (ctx.layout.hasColorRules) {
    for (let row = start; row <= bounds.r1; row++) take(refName(col, row));
  } else eachPresent(ctx.sheet.styles, { ...bounds, c0: col, c1: col, r0: start }, take);
  if (count < bounds.r1 - start + 1) colors.add("none");
  return [...colors];
}

function SortColor({ ctx, bounds, header, item, update }: {
  ctx: Ctx; bounds: Rect; header: boolean; item: SortKey; update: (k: SortKey) => void;
}) {
  const { kind, value } = item.color!;
  const colors = useMemo(() => colorsIn(ctx, bounds, item.col, header, kind),
    [ctx.layout, bounds.r0, bounds.r1, item.col, header, kind]);
  return <div className="sort-colors">
    <div className="row-gap">
      <div className="seg small">
        <button className={item.asc ? "on" : ""} aria-pressed={item.asc} onClick={() => update({ ...item, asc: true })}>{ui("置顶")}</button>
        <button className={!item.asc ? "on" : ""} aria-pressed={!item.asc} onClick={() => update({ ...item, asc: false })}>{ui("置底")}</button>
      </div>
      <span className="muted">{item.color?.conditional ? ui("颜色包含条件格式") : ui("按直接设置的颜色")}</span>
    </div>
    <ColorChoices colors={colors} selected={value} choose={(color) => update({ ...item, color: { ...item.color, kind, value: color } })} />
    {colors.length < 2 && <span className="muted">{ui("此列只有一种颜色，排序不会改变顺序。")}</span>}
  </div>;
}

export function SortKeys({ ctx, bounds, header, keys, setKeys }: {
  ctx: Ctx; bounds: Rect; header: boolean; keys: SortKey[]; setKeys: (value: SortKey[]) => void;
}) {
  const cols = Array.from({ length: bounds.c1 - bounds.c0 + 1 }, (_, i) => bounds.c0 + i);
  const column = (c: number) => header ? ui("{0} 列（{1}）", indexToCol(c), ctx.layout.text(refName(c, bounds.r0)) || ui("空")) : ui("{0} 列", indexToCol(c));
  const swap = (a: number, b: number) => {
    const next = keys.slice();
    [next[a], next[b]] = [next[b], next[a]];
    setKeys(next);
  };
  const choices = (col: number) => {
    const rule = validationAt(ctx.sheet, col, bounds.r0 + Number(header))?.rule;
    return rule?.kind === "list" ? rule.options.map((o: { value: string }) => o.value) : [];
  };
  const edit = (index: number, item: SortKey) => setKeys(keys.map((k, j) => index === j ? item : k));
  const mode = (col: number, kind: string): SortKey => {
    if (kind === "custom") return { col, asc: true, order: choices(col) };
    if (kind === "bg" || kind === "fc") {
      const colors = colorsIn(ctx, bounds, col, header, kind);
      return { col, asc: true, color: { kind, value: colors[0] ?? "none", ...(ctx.layout.hasColorRules && { conditional: true }) } };
    }
    return { col, asc: kind === "asc" };
  };
  return <>
    {keys.map((key, i) => {
      const label = i === 0 ? ui("主要关键字") : ui("次要关键字 {0}", i);
      const kind = key.color?.kind ?? (key.order ? "custom" : key.asc ? "asc" : "desc");
      return <div key={i} className="sort-key">
        <div className="field-label">
          {label}<span className="tb-flex" />
          {i > 0 && <button className="icon-btn mini" aria-label={ui("上移{0}", label)} onClick={() => swap(i, i - 1)}>
            <I.chevronDown size={13} style={{ transform: "rotate(180deg)" }} />
          </button>}
          {i < keys.length - 1 && <button className="icon-btn mini" aria-label={ui("下移{0}", label)} onClick={() => swap(i, i + 1)}>
            <I.chevronDown size={13} />
          </button>}
          {keys.length > 1 && <button className="icon-btn mini" aria-label={ui("移除{0}", label)} onClick={() => setKeys(keys.filter((_, j) => j !== i))}>
            <I.close size={12} />
          </button>}
        </div>
        <div className="row-gap">
          <select className="select" aria-label={label} value={key.col} onChange={(e) => edit(i, mode(Number(e.target.value), kind))}>
            {cols.map((c) => <option key={c} value={c} disabled={keys.some((k, j) => j !== i && k.col === c)}>{column(c)}</option>)}
          </select>
          <select className="select" aria-label={ui("{0}排序方式", label)} value={kind} onChange={(e) => edit(i, mode(key.col, e.target.value))}>
            <option value="asc">{ui("升序")}</option><option value="desc">{ui("降序")}</option>
            <option value="custom">{ui("自定义顺序")}</option><option value="bg">{ui("单元格颜色")}</option><option value="fc">{ui("字体颜色")}</option>
          </select>
        </div>
        {key.color && <SortColor ctx={ctx} bounds={bounds} header={header} item={key} update={(k) => edit(i, k)} />}
        {key.order && <div className="sort-custom">
          <textarea className="input" aria-label={ui("{0}自定义顺序", label)} rows={3} placeholder={ui("每行一个值，例如\n紧急\n普通")}
            value={key.order.join("\n")} onChange={(e) => edit(i, { ...key, order: e.target.value.split("\n") })} />
          <div className="row-gap">
            <span className="muted">{ui("未列出的值排在后面")}</span>
            <span className="tb-flex" />
            <button className="link-btn" onClick={() => {
              const values = new Set<string>();
              for (let r = bounds.r0 + Number(header); r <= bounds.r1; r++) {
                const v = ctx.layout.text(refName(key.col, r)).trim();
                if (v) values.add(v);
              }
              edit(i, { ...key, order: [...values] });
            }}>{ui("提取本列值")}</button>
          </div>
        </div>}
      </div>;
    })}
    {keys.length < cols.length && <button className="link-btn" onClick={() =>
      setKeys([...keys, { col: cols.find((c) => !keys.some((k) => k.col === c))!, asc: true }])}>
      <I.plus size={12} /> {ui("添加次要关键字")}
    </button>}
  </>;
}
