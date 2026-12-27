import { ui, sheetError } from "./i18n";
import { useLayoutEffect, useRef, useState } from "react";
import { calculationPlan } from "../shared/pivot.js";
import { Dialog } from "./ui";

export type Calculation = { name: string; formula: string; mode: "sum" | "custom" };
type Props = {
  initial: Calculation & { old?: string };
  fields: { col: number; name: string }[];
  names: string[];
  close: () => void;
  save: (calc: Calculation, old?: string) => void;
  remove: (name: string) => void;
};

export function availableCalculationName(names: string[], base = ui("计算字段")) {
  const used = new Set(names);
  let i = 1;
  while (used.has(base + i)) i++;
  return base + i;
}

export function CalculatedFieldDialog({ initial, fields, names, close, save, remove }: Props) {
  const [draft, setDraft] = useState(initial);
  const formulaRef = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const input = formulaRef.current;
    if (!input || caret.current === null) return;
    input.focus();
    input.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [draft]);
  const name = draft.name.trim();
  const formula = draft.formula.trim();
  const empty = !formula.replace(/^=/, "").trim();
  const nameError = !name ? ui("请输入字段名") :
    name !== draft.old && names.includes(name) ? ui("字段名已存在，请换一个名称") : "";
  let error = "";
  if (!empty) {
    try {
      calculationPlan(draft, fields);
    } catch (e) {
      error = e instanceof Error ? sheetError(e.message) : ui("请检查公式");
    }
  }
  const insert = (field: string) => {
    const input = formulaRef.current;
    if (!input) return;
    const value = "'" + field.replaceAll("'", "''") + "'";
    const a = input.selectionStart ?? draft.formula.length, b = input.selectionEnd ?? a;
    caret.current = a + value.length;
    setDraft({ ...draft, formula: draft.formula.slice(0, a) + value + draft.formula.slice(b) });
  };
  const old = draft.old;
  return (
    <Dialog
      title={old ? ui("编辑计算字段") : ui("添加计算字段")}
      width={488}
      onClose={close}
      okDisabled={empty || !!error || !!nameError}
      onOk={() => save({ name, mode: draft.mode, formula: formula.startsWith("=") ? formula : "=" + formula }, old)}
    >
      <div className="calc-dialog">
        <label className="field-label" htmlFor="pivot-calc-name">{ui("字段名")}</label>
        <input className="input" id="pivot-calc-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        {nameError && <div className="field-error" role="alert">{nameError}</div>}
        <div className="field-label">{ui("源数据字段")}</div>
        <div className="calc-fields">
          {fields.map((f) => (
            <button key={f.col} className="fn-cat" title={f.name} onMouseDown={(e) => e.preventDefault()} onClick={() => insert(f.name)}>
              {f.name}
            </button>
          ))}
        </div>
        <label className="field-label" htmlFor="pivot-calc-formula">{ui("公式")}</label>
        <input className="input mono" id="pivot-calc-formula" ref={formulaRef} autoFocus spellCheck={false}
          value={draft.formula} aria-invalid={!!error}
          onChange={(e) => setDraft({ ...draft, formula: e.target.value })} />
        {error ? <div className="field-error" role="alert">{error}</div> :
          <div className="muted">{ui("点击上方字段插入公式，字段名用单引号括起。")}</div>}
        <div className="field-label">{ui("汇总方式")}</div>
        <div className="seg small">
          <button className={draft.mode === "sum" ? "on" : ""} onClick={() => setDraft({ ...draft, mode: "sum" })}>{ui("求和")}</button>
          <button className={draft.mode === "custom" ? "on" : ""} onClick={() => setDraft({ ...draft, mode: "custom" })}>{ui("自定义公式")}</button>
        </div>
        <div className="muted">{draft.mode === "sum" ? ui("先对每个字段求和，再按公式计算。") : ui("使用 SUM、AVERAGE 等函数汇总每组数据。")}</div>
        {old && (
          <div className="row-gap">
            <button className="link-btn" onClick={() => setDraft({
              name: availableCalculationName(names, ui("{0} 副本", old)), formula: draft.formula, mode: draft.mode,
            })}>{ui("复制计算字段")}</button>
            <button className="link-btn danger-text" onClick={() => remove(old)}>{ui("删除计算字段")}</button>
          </div>
        )}
      </div>
    </Dialog>
  );
}
