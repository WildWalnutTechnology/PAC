// 选择、拖入、附件预览和服务端校验用同一份清单。TXT 仅在用户主动导入时接管。
const names = ["xlsx", "xls", "xlsm", "ods", "numbers", "csv", "tsv", "txt"];
export const acceptFiles = names.map((name) => "." + name).join(",");
export const importHint = "请选择 Excel、ODS、Numbers、CSV、TSV 或 TXT 文件";
const extensions = new RegExp("\\.(" + names.join("|") + ")$", "i");

export function fileFormat(name) {
  return extensions.exec(name)?.[1].toLowerCase();
}

export function fileTitle(name) {
  return String(name).replace(extensions, "").trim() || "导入的表格";
}

export function isTextFormat(format) {
  return format === "csv" || format === "tsv" || format === "txt";
}

export function isBookFile(name) {
  const format = fileFormat(name);
  return !!format && !isTextFormat(format);
}
