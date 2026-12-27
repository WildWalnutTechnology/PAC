import { ui, uiLocale } from "./i18n";
import { useState } from "react";
import type { revisionDiff } from "../shared/revisionDiff.js";
import { I } from "./icons";
import { Popover } from "./ui";
import { RevisionDetails } from "./RevisionDetails";
import type { Raw, Sheet } from "./types";

export type Differences = ReturnType<typeof revisionDiff>;
type Props = {
  diff: Differences; index: number; select: (i: number) => void;
  historySheet?: Sheet; currentSheet?: Sheet;
  live: boolean; toggle: (on: boolean) => void; reveal: boolean; setReveal: (on: boolean) => void;
};
const show = (v: Raw | null, exists: boolean) => !exists ? ui("无此位置") : v === null ? ui("空白") : String(v);
export function RevisionChanges({ diff, index, select, live, toggle, reveal, setReveal, historySheet, currentSheet }: Props) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [detail, inspect] = useState<HTMLElement | null>(null);
  const change = diff.cells[index];
  const length = diff.cells.length;
  const caption = diff.count ? ui("{0} 个单元格不同", diff.count.toLocaleString(uiLocale)) : diff.areas.length ? ui("单元格相同") : ui("内容与当前版本一致");
  const tip = diff.count > length ? ui("可定位其中 {0} 个单元格", length.toLocaleString(uiLocale)) : undefined;
  return (
    <div className="revision-changes">
      <div className="revision-options">
        <div className="seg small">
          <button aria-pressed={!live} className={!live ? "on" : ""} onClick={() => toggle(false)}>{ui("历史版本")}</button>
          <button aria-pressed={live} className={live ? "on" : ""} onClick={() => toggle(true)}>{ui("当前版本")}</button>
        </div>
        <span className="revision-summary" title={tip}>{caption}</span>
        {!!diff.areas.length && <button className="link-btn revision-areas" onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
          aria-expanded={!!anchor}>{ui("其他变化：{0}", diff.areas.length)} <I.chevronDown size={13} /></button>}
        {anchor && <Popover anchor={anchor} onClose={() => setAnchor(null)}>
          <div className="revision-structure">
            <b>{ui("还原时也会更改")}</b>
            {diff.areas.map((area: string, i: number) => <div key={i}>{area}</div>)}
          </div>
        </Popover>}
        <span className="tb-flex" />
        <label><input type="checkbox" checked={reveal} onChange={(e) => setReveal(e.currentTarget.checked)} />{ui("显示隐藏行列")}</label>
      </div>
      {change && <div className="revision-inspector">
        <div className="revision-navigate">
          <button className="icon-btn" aria-label={ui("上一处差异")} disabled={length < 2} onClick={() => select((index + length - 1) % length)}>
            <I.chevronLeft size={14} />
          </button>
          <span>{index + 1} / {length}</span>
          <button className="icon-btn" aria-label={ui("下一处差异")} disabled={length < 2} onClick={() => select((index + 1) % length)}>
            <I.chevronRight size={14} />
          </button>
        </div>
        <button className="link-btn revision-location" title={change.name + "!" + change.ref} onClick={() => select(index)}>
          {change.name} · {change.ref}
        </button>
        <button className="link-btn revision-inspect" data-inspect={ui("差异")} aria-label={ui("查看差异详情")} aria-expanded={!!detail} onClick={(e) => inspect(detail ? null : e.currentTarget)}>
          <span>{change.kind}</span>{ui("详情")} <I.chevronDown size={13} />
        </button>
        {detail && <RevisionDetails anchor={detail} close={() => inspect(null)}
          address={change.name + " · " + change.ref} refName={change.ref} note={change.note}
          historical={change.historical ? historySheet : undefined} current={change.live ? currentSheet : undefined} />}
        {change.before !== change.after && <>
          <span className="revision-value"><small>{ui("历史")}</small><b title={show(change.after, change.historical)}>{show(change.after, change.historical)}</b></span>
          <span className="revision-value"><small>{ui("当前")}</small><b title={show(change.before, change.live)}>{show(change.before, change.live)}</b></span>
        </>}
        {!(live ? change.live : change.historical) && <small className="muted">{ui("此版本中没有该位置")}</small>}
      </div>}
      {tip && <small className="muted">{tip}</small>}
    </div>
  );
}
