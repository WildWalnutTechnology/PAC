// Excel 与 ODS 都可以保存比静态区域复杂得多的名称。保留无效的局部占位，
// 否则同名的全簿区域会接管引用，看起来有值，实际已算错。
import { MAX_NAMES, nameAddress, validRangeName } from "../shared/namedRanges.js";

const absolute = /^(?:\$[a-z]{1,3}\$[1-9]\d{0,6}(?::\$[a-z]{1,3}\$[1-9]\d{0,6})?|\$[a-z]{1,3}:\$[a-z]{1,3}|\$[1-9]\d{0,6}:\$[1-9]\d{0,6})$/i;

export function absoluteRange(sheet, address) {
  if (!sheet || !absolute.test(address)) return null;
  const data = address.replace(/^(\$[A-Z]{1,3})\$1:(\$[A-Z]{1,3})\$1048576$/i, "$1:$2")
    .replace(/^\$A(\$\d+):\$XFD(\$\d+)$/i, "$1:$2");
  const range = nameAddress(data, sheet);
  return range ? { sheet, range } : null;
}

export class ImportedNames {
  entries = new Map();
  skipped = 0;

  add(name, owner, ref, hidden = false) {
    if (!validRangeName(name)) return;
    const key = (owner?.id ?? "") + "!" + name.toUpperCase();
    if (this.entries.has(key)) ref = "";
    else if (this.entries.size >= MAX_NAMES) { this.skipped++; return; }
    this.entries.set(key, { name, owner, ref: ref?.length <= 512 ? ref : "", hidden });
  }

  restore(sheets, addressOf, report) {
    if (!this.entries.size || !sheets.length) return;
    const byName = new Map(sheets.map((s) => [s.name.toLowerCase(), s]));
    for (const { name, owner, ref, hidden } of this.entries.values()) {
      const source = addressOf(ref, byName);
      if (!source && ref !== "#REF!") this.skipped++;
      const item = { name, range: source?.range ?? "#REF!", ...(owner && { scope: owner.id }), ...(hidden && { hidden: true }) };
      const sheet = source?.sheet ?? owner ?? sheets[0];
      (sheet.namedRanges ??= []).push(item);
    }
    if (this.skipped) report.unsupportedNames = this.skipped;
  }
}
