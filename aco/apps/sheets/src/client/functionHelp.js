// Parameter names used in the reference table. Variables such as x and lambda stay literal.
const labels = new Map([
  ["timestamp", "时间戳"], ["time_unit", "时间单位"],
  ["array_or_range", "数组或范围"],
  ["array", "数组"], ["initial_value", "初始值"], ["rows", "行数"], ["columns", "列数"],
  ["data_array", "数据数组"], ["bins_array", "分组区间数组"],
  ["rate", "利率"], ["nper", "期数"], ["pmt", "每期付款额"],
  ["pv", "现值"], ["fv", "终值"], ["type", "付款时间"],
  ["条件_范围", "条件范围"],
]);

/**
 * Split before translation so punctuation in a translated label cannot move
 * the active parameter. Keep optional brackets, alternatives and repeat markers.
 * @param {{name:string, category:string, syntax:string, description:string}} fn
 * @param {(key:string) => string} ui
 */
export function functionHelp(fn, ui) {
  const parameters = fn.syntax.slice(fn.name.length + 1, -1);
  const args = parameters ? parameters.split(/,\s*/).map((part) =>
    part.replace(/[^[\]|.]+/g, (token) => {
      const key = token.trim();
      const base = key.replace(/\s*\d+$/, "");
      const label = labels.get(base) ?? base;
      if (!/[\u4e00-\u9fff]/.test(label)) return token;
      return token.replace(base, () => ui(label));
    }),
  ) : [];
  return { ...fn, description: ui(fn.description), syntax: fn.name + "(" + args.join(", ") + ")", args };
}


// In LET, MAP, LAMBDA and SWITCH a repeating group precedes a final argument.
// The commas in the current call tell us whether the user is editing that last value.
/** @param {string[]} args @param {number} index @param {boolean} more */
export function activeParameter(args, index, more) {
  const last = args.length - 1;
  if (last > 1 && args[last - 1].includes("...")) {
    const group = args.findIndex((part) => part.startsWith("["));
    const size = last - 1 - group;
    if (group >= 0 && size > 0 && index >= group) {
      const offset = (index - group) % size;
      return !more && !offset ? last : group + offset;
    }
  }
  return index >= last && args[last]?.includes("...") ? last : index;
}
