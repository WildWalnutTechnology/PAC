import { ui } from "./i18n";
import { I } from "./icons";
import * as cmd from "./commands";
import type { Ctx } from "./commands";

export function selRange(ctx: Ctx) {
  return cmd.fmt(cmd.clampToSheet(ctx.sheet, cmd.primary(ctx.sel)));
}

export function RangeInput({ value, onChange, ctx, label = ui("应用范围"), multiple = false }: { value: string; onChange: (v: string) => void; ctx: Ctx; label?: string; multiple?: boolean }) {
  return (
    <div className="range-input">
      <input className="input" aria-label={label} value={value} onChange={(e) => onChange(e.target.value.toUpperCase())} placeholder={multiple ? ui("例如 A1:B10,D1:D10") : ui("例如 A1:B10")} />
      <button className="icon-btn" aria-label={ui("使用当前选区")} data-tip={ui("使用当前选区")} onClick={() => onChange(multiple ? cmd.selectedAreas(ctx) : selRange(ctx))}>
        <I.gridlines size={14} />
      </button>
    </div>
  );
}
