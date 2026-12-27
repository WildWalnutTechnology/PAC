import { ui } from "./i18n";
import { parseRef } from "../shared/formula.js";
import { checkValidation, validationAt } from "../shared/model.js";
import { dispatch, type Ctx } from "./commands";
import { toast } from "./ui";

export function keepValues(ctx: Ctx, ref: { sheet: string; cell: string }) {
  const { ctl } = ctx;
  try {
    const cells = ctl.importSnapshot(ref.sheet, ref.cell);
    const values = ctl.valuesOf(ref.sheet);
    for (const key of Object.keys(cells)) {
      const { col, row } = parseRef(key);
      const value = values[key];
      const rule = validationAt(ctl.sheet(ref.sheet), col, row)?.rule;
      if (rule?.strict && !checkValidation(rule, value)) return toast(ui("{0} 不符合数据验证要求，已保留原引用", key), "error");
    }
    if (dispatch(ctx, [{ type: "setCells", sheet: ref.sheet, cells }], { label: ui("断开引用"), requireUnchanged: true })) {
      toast(ui("已断开引用，数据保留为普通值"));
    }
  } catch (error) {
    toast(error instanceof Error ? error.message : ui("无法断开引用"), "error");
  }
}
