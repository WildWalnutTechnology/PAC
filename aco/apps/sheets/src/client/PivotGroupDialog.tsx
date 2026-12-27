import { ui, sheetError, listSeparator } from "./i18n";
import { useMemo, useState } from "react";
import { groupInterval } from "../shared/pivotGroups.js";
import { uid } from "../shared/model.js";
import { ValueChecklist } from "./FilterMenu";
import { I } from "./icons";
import type { PivotFieldOptions } from "./types";
import { Dialog } from "./ui";

type Group = { id?: string; name: string; items: string[] };
type Item = [string, number];
type Props = {
  fieldName: string;
  names: string[];
  close: () => void;
  apply: (options: PivotFieldOptions) => boolean;
};

function FieldName({ value, change }: { value: string; change: (value: string) => void }) {
  return (
    <label className="group-input">
      <span className="field-label">{ui("分组字段名")}</span>
      <input className="input" maxLength={80} value={value} onChange={(e) => change(e.target.value)} />
    </label>
  );
}

const fieldError = (name: string, names: string[]) =>
  !name.trim() ? ui("请填写字段名") : names.includes(name.trim()) ? ui("字段名已存在，请换一个名称") : "";

export function NumberGroupDialog({ fieldName, names, initial, close, apply }: Props & { initial?: PivotFieldOptions["num"] }) {
  const [name, setName] = useState(fieldName);
  const [start, setStart] = useState(String(initial?.start ?? 0));
  const [end, setEnd] = useState(String(initial?.end ?? ""));
  const [step, setStep] = useState(String(initial?.step ?? 10));
  const num = { start: Number(start), end: end.trim() ? Number(end) : undefined, step: Number(step) };
  let error = fieldError(name, names) || (!start.trim() || !Number.isFinite(num.start) ? ui("请输入有效的起始值")
    : !(num.step > 0) || !Number.isFinite(num.step) ? ui("步长应大于 0")
    : num.end != null && (!Number.isFinite(num.end) || num.end <= num.start) ? ui("终止值应大于起始值") : "");
  const preview = [];
  if (!error) {
    try {
      for (let i = 0; i < 3; i++) {
        const n = num.start + i * num.step;
        if (num.end != null && n >= num.end) break;
        preview.push(groupInterval(n, num, true).label);
      }
      if (num.end == null || num.end > num.start + 3 * num.step) preview.push("…");
      if (num.end != null) preview.push("≥" + num.end);
    } catch (e) {
      error = e instanceof Error ? sheetError(e.message) : ui("请调整数值区间");
    }
  }
  return (
    <Dialog title={ui("数值分组")} onClose={close} okDisabled={!!error}
      onOk={() => { if (apply({ name: name.trim(), num })) close(); }}>
      <div className="group-dialog">
        <FieldName value={name} change={setName} />
        <div className="group-numbers">
          <label className="group-input"><span className="field-label">{ui("起始值")}</span>
            <input className="input" autoFocus inputMode="decimal" value={start} onChange={(e) => setStart(e.target.value)} /></label>
          <label className="group-input"><span className="field-label">{ui("终止值")}</span>
            <input className="input" inputMode="decimal" placeholder={ui("不限")} value={end} onChange={(e) => setEnd(e.target.value)} /></label>
          <label className="group-input"><span className="field-label">{ui("步长")}</span>
            <input className="input" inputMode="decimal" value={step} onChange={(e) => setStep(e.target.value)} /></label>
        </div>
        {error ? <div className="field-error" role="alert">{error}</div> :
          <div className="group-preview">
            <div className="muted">{ui("区间包含左端值，不含右端值")}</div>
            <div>{["<" + num.start, ...preview].join(listSeparator)}</div>
          </div>}
      </div>
    </Dialog>
  );
}

function defaultName(items: string[], used: string[]) {
  const sample = items.slice(0, 3).join(listSeparator);
  if (sample && sample.length < 60) {
    const label = items.length === 1 ? ui("{0}组", sample) : items.length > 3 ? ui("{0}等", sample) : sample;
    if (!used.includes(label)) return label;
  }
  let n = 1;
  while (used.includes(ui("分组{0}", n))) n++;
  return ui("分组{0}", n);
}

function initialGroups(groups: Group[], selected: string[], parent: boolean) {
  groups = groups.map((g, i) => ({ ...g, id: g.id ?? "group_" + i }));
  const assigned = new Set(groups.flatMap((g) => g.items));
  const fresh = parent ? [] : selected.filter((label) => !assigned.has(label));
  if (groups.length && !fresh.length) {
    const picked = new Set(selected);
    const index = groups.findIndex((g) => parent ? picked.has(g.name) : g.items.some((t) => picked.has(t)));
    return { groups, index: Math.max(0, index) };
  }
  const group = { id: uid("pg"), name: defaultName(fresh, groups.map((g) => g.name)), items: fresh };
  return { groups: [...groups, group], index: groups.length };
}

export function ElementGroupDialog({ fieldName, names, initial, selected, parent, items, close, apply }: Props & {
  initial: Group[];
  selected: string[];
  parent: boolean;
  items: Item[];
}) {
  const [name, setName] = useState(fieldName);
  const [{ groups, index }, setDraft] = useState(() => initialGroups(initial, selected, parent));
  const [query, setQuery] = useState("");
  const group = groups[index];
  const checked = useMemo(() => new Set(group.items), [group.items]);
  const assigned = useMemo(() => {
    const result = new Map<string, string>();
    groups.forEach((g, i) => { if (i !== index) for (const item of g.items) result.set(item, g.name); });
    return result;
  }, [groups, index]);
  // 暂时从数据源消失的元素仍应可见和可移除，保存其他组时不隐式删除它们。
  const all = useMemo(() => {
    const counts = new Map(items);
    for (const g of initial) for (const label of g.items) if (!counts.has(label)) counts.set(label, 0);
    return [...counts.entries()];
  }, [items, initial]);
  const shown = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return term ? all.filter(([text]) => text.toLocaleLowerCase().includes(term)) : all;
  }, [all, query]);
  const groupNames = new Set(groups.map((g) => g.name.trim()));
  const groupError = groupNames.has("") ? ui("请填写分组名称")
    : groupNames.size !== groups.length ? ui("组名不能重复")
    : groups.some((g) => !g.items.length) ? ui("每个分组至少选择一个元素") : "";
  const error = fieldError(name, names) || groupError ||
    (all.some(([text]) => groupNames.has(text) && !checked.has(text) && !assigned.has(text)) ? ui("组名与未分组元素重名") : "");
  const change = (patch: Partial<Group>) => setDraft({ index, groups: groups.map((g, i) => i === index ? { ...g, ...patch } : g) });
  const switchTo = (i: number, next = groups) => {
    setQuery("");
    setDraft({ index: i, groups: next });
  };
  const add = () => switchTo(groups.length, [...groups, { id: uid("pg"), name: defaultName([], groups.map((g) => g.name)), items: [] }]);
  const remove = () => switchTo(Math.max(0, index - 1), groups.filter((_, i) => i !== index));
  const confirm = () => {
    if (!error && apply({ name: name.trim(), groups: groups.map((g) => ({ ...g, name: g.name.trim() })) })) close();
  };
  return (
    <Dialog title={ui("元素分组")} width={472} onClose={close} okDisabled={!!error} onOk={confirm}>
      <div className="group-dialog">
        <FieldName value={name} change={setName} />
        <div className="group-input">
          <div className="group-tools">
            <label className="field-label" htmlFor="pivot-group-name">{ui("分组名称")}</label>
            <button className="link-btn" disabled={!!error || checked.size + assigned.size >= all.length} onClick={add}><I.plus size={14} />{ui("添加分组")}</button>
          </div>
          <div className="group-options">
            {groups.length > 1 && <select className="select" aria-label={ui("切换分组")} value={index}
              disabled={!!groupError} onChange={(e) => switchTo(Number(e.target.value))}>
              {groups.map((g, i) => <option key={i} value={i}>{g.name || ui("未命名")}</option>)}
            </select>}
            <input className="input" id="pivot-group-name" value={group.name} maxLength={80}
              onChange={(e) => change({ name: e.target.value })} autoFocus onFocus={(e) => e.target.select()} />
            {groups.length > 1 && <button className="icon-btn" onClick={remove} aria-label={ui("删除当前分组")} data-tip={ui("删除当前分组")}><I.trash size={16} /></button>}
          </div>
        </div>
        <div className="group-list">
          <label className="search-box">
            <I.search size={15} />
            <input aria-label={ui("搜索分组元素")} data-local-enter placeholder={ui("搜索元素")} value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <ValueChecklist key={index} items={shown} values={checked} assigned={assigned} onChange={(s) => change({ items: [...s] })} />
        </div>
        <div className="group-tools">
          <span className="muted">{ui("已选 {0} 项，共 {1} 项", checked.size, all.length)}</span>
          {checked.size > 0 && <button className="link-btn" onClick={() => change({ items: [] })}>{ui("清空已选")}</button>}
        </div>
        {error && (group.items.length > 0 || !group.name.trim() || !name.trim()) &&
          <div className="field-error" role="alert">{error}</div>}
      </div>
    </Dialog>
  );
}
