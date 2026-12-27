// Excel 数据验证在文件里按区域存储。直接处理 sqref，避免整列验证被展开成上百万个单格对象。
import { posix } from "node:path";
import JSZip from "jszip";
import { filterColors, filterReader, restoreFilters, writeFilter, writeDefinedNames } from "./xlsxFilters.js";
import { validationSource } from "../shared/namedRanges.js";
import { restoreCellLinks, writeCellLinks } from "./officeLinks.js";
import { writePivots } from "./xlsxPivots.js";
import { pivotNS } from "./pivotConfig.js";
import { partLinks, scan } from "./xlsxArchive.js";
import { readViews, writeViews } from "./xlsxViews.js";
import { evaluateWorkbook, formatRange, quoteSheetName } from "../shared/formula.js";
import { listSourceValues, uid } from "../shared/model.js";
import { absolute, boundedRange, excelOperator, pacOperator, readConditionalFormats } from "./xlsxFormatting.js";
import { writeCharts } from "./xlsxCharts.js";
import { writeArrayMetadata } from "./xlsxArrays.js";
import { checkboxStyles, featureRelation, restoreCheckboxes, writeCheckboxes } from "./xlsxControls.js";
import { escapeXml } from "./chartXml.js";
import { restoreSparklines, sparkReader, sparkTheme, writeSparklines } from "./xlsxSparklines.js";

const controlNS = "urn:pac:sheets:validation:1";

const flag = (v) => v === "1" || v === "true";

// Excel 的内联序列用逗号分隔，公式长度最多 255 个字符。长选项与含标点的值放到隐藏工作表。
export function validationWriter(wb, doc, names) {
  const lists = new Map();
  let helper;
  const listFormula = (sheet, rule) => {
    const source = validationSource(doc, sheet, rule.source);
    if (source && (source.bounds.c0 === source.bounds.c1 || source.bounds.r0 === source.bounds.r1)) {
      if (source.named) {
        const scope = source.scope;
        const prefix = scope && scope !== sheet ? quoteSheetName(names.get(scope.id)) + "!" : "";
        return prefix + source.named.name;
      }
      const prefix = source.target === sheet ? "" : quoteSheetName(names.get(source.target.id)) + "!";
      return prefix + absolute(source.bounds);
    }
    const choices = rule.options.map((option) => String(option.value));
    if (!choices.length) return null;
    const inline = '"' + choices.join(",") + '"';
    if (inline.length <= 255 && !choices.some((s) => /[,"\r\n]/.test(s))) return inline;
    const key = JSON.stringify(choices);
    if (!lists.has(key)) {
      if (!helper) {
        const taken = new Set([...names.values()].map((s) => s.toLowerCase()));
        let name = "PAC 下拉选项";
        for (let i = 2; taken.has(name.toLowerCase()); i++) name = "PAC 下拉选项 " + i;
        helper = wb.addWorksheet(name, { state: "hidden" });
      }
      const col = lists.size;
      choices.forEach((value, i) => { helper.getCell(i + 1, col + 1).value = value; });
      lists.set(key, quoteSheetName(helper.name) + "!" + absolute({ c0: col, c1: col, r0: 0, r1: choices.length - 1 }));
    }
    return lists.get(key);
  };

  return (sheet, ws) => {
    for (const { range, rule } of sheet.validations) {
      const bounds = boundedRange(range);
      if (!bounds) continue;
      const data = { allowBlank: true, showErrorMessage: true, errorStyle: rule.strict ? "stop" : "warning" };
      if (rule.help) Object.assign(data, { showInputMessage: true, prompt: String(rule.help).slice(0, 255) });
      if (rule.kind === "list") {
        const formula = listFormula(sheet, rule);
        if (!formula) continue;
        data.type = "list";
        if (rule.hideArrow) data.showDropDown = true;
        if (rule.multiple) {
          data.errorTitle = "PAC 多选列表";
          data.error = "请从列表中选择选项。多选内容可在 PAC Sheets 中编辑。";
        }
        data.formulae = [formula];
        const colors = rule.options.filter((o) => /^#[0-9a-f]{6}$/i.test(o.color)).map((o) => [o.value, o.color]);
        if (rule.multiple || colors.length || rule.noColor === false)
          data.pac = { multiple: !!rule.multiple, noColor: !!rule.noColor, colors };
      } else if (rule.kind === "checkbox") {
        // 常规 Excel 验证仍可限制 0/1。新式复选框额外用样式标记布尔格，数字格不得改成布尔值。
        data.errorTitle = rule.valueType === "boolean" ? "PAC 布尔复选框" : "PAC 复选框";
        data.error = "勾选请输入 1，取消勾选请输入 0";
        if (rule.valueType === "boolean") {
          const cell = formatRange(bounds).split(":")[0];
          data.type = "custom";
          data.formulae = [`OR(ISLOGICAL(${cell}),${cell}=0,${cell}=1)`];
        } else {
          data.type = "whole";
          data.operator = "between";
          data.formulae = [0, 1];
        }
        data.pac = { checkbox: true, ...(rule.valueType === "boolean" && { boolean: true }) };
      } else if (["number", "date", "textLength"].includes(rule.kind)) {
        data.type = rule.kind === "number" ? (rule.integer ? "whole" : "decimal") : rule.kind;
        if (rule.kind === "date" && rule.picker === false) data.pac = { picker: false };
        data.operator = excelOperator.get(rule.op) ?? "between";
        const args = rule.op === "valid" ? (data.type === "date" ? [1, 2958465] : [-1e307, 1e307])
          : /between/i.test(data.operator) ? [Number(rule.a), Number(rule.b)] : [Number(rule.a)];
        if (args.some((n) => !Number.isFinite(n))) continue;
        data.formulae = data.type === "date" ? args.map((n) => new Date((n - 25569) * 86400000)) : args;
      } else continue;
      ws.dataValidations.add(formatRange(bounds), data);
    }
  };
}

// ExcelJS 4.4 没有序列化两项显示开关，且在渐变数据条后会写入一个没有对应扩展的空 id。
// 仅对自己刚写出的、确实含这些规则的工作表修正，避免重写普通文件或匹配用户输入的 XML。
export async function writeWorkbook(wb, { drawings, hyperlinks, arraySheets, controls, filters, sparklines, views, pivots, definedNames }) {
  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  let zip;
  if (definedNames.length || wb.worksheets.some((ws) => ws.autoFilter)) {
    zip = await JSZip.loadAsync(buffer);
    await writeDefinedNames(zip, wb.worksheets, definedNames);
  }
  const colors = filters.size && await filterColors(zip, filters);
  for (const ws of wb.worksheets) {
    const bars = ws.conditionalFormattings.flatMap((f) => f.rules).filter((r) => r.type === "dataBar");
    const dropdown = Object.values(ws.dataValidations.model).some((r) => r?.showDropDown || r?.pac);
    const filter = filters.get(ws.id);
    if (!bars.length && !dropdown && !filter && !hyperlinks.has(ws.id) && !arraySheets.has(ws.id) && !sparklines.has(ws.id) && !views.has(ws.id)) continue;
    zip ??= await JSZip.loadAsync(buffer);
    const path = "xl/worksheets/sheet" + ws.id + ".xml";
    let xml = await zip.file(path).async("string");
    if (arraySheets.has(ws.id)) {
      xml = xml.replace(/<c ([^>]+)>(?=<f t="array")/g, '<c $1 cm="1">');
    }
    if (bars.length) {
      const only = new Set(bars.filter((r) => r.showValue === false).map((r) => r.priority));
      xml = xml.replace(/<extLst><ext uri="\{B025F937-C7B1-47D3-B67F-A62EFF666E3E\}" [^>]+><x14:id\/><\/ext><\/extLst>/g, "")
        .replace(/(<cfRule type="dataBar" priority="(\d+)">)<dataBar>/g, (tag, prefix, priority) =>
          only.has(Number(priority)) ? prefix + '<dataBar showValue="0">' : tag);
    }
    if (dropdown || filter) {
      // 用可忽略的命名空间附加界面选项，标准校验的类型、取值和范围始终以工作簿为准。
      xml = xml.replace(/mc:Ignorable="([^"]*)"/, (_, namespaces) =>
        'xmlns:pac="' + controlNS + '" mc:Ignorable="' + namespaces + ' pac"');
    }
    if (filter) xml = writeFilter(xml, filter, colors);
    if (dropdown) {
      xml = xml.replace(/<dataValidation [^>]*sqref="([A-Z0-9:]+)"[^>]*>/g, (tag, range) => {
        const rule = ws.dataValidations.find(range) ?? ws.dataValidations.find(range.split(":")[0]);
        const extra = (rule?.showDropDown ? 'showDropDown="1" ' : "") +
          (rule?.pac ? 'pac:control="' + escapeXml(JSON.stringify(rule.pac)) + '" ' : "");
        return tag.replace("<dataValidation ", () => "<dataValidation " + extra);
      });
    }
    if (hyperlinks.has(ws.id)) xml = await writeCellLinks(zip, path, xml, hyperlinks.get(ws.id));
    if (sparklines.has(ws.id)) xml = writeSparklines(xml, sparklines.get(ws.id), ws.name);
    if (views.has(ws.id)) xml = await writeViews(zip, ws.id, xml, views.get(ws.id));
    zip.file(path, xml);
  }
  if (controls.size) {
    zip ??= await JSZip.loadAsync(buffer);
    await writeCheckboxes(zip, controls);
  }
  if (arraySheets.size) await writeArrayMetadata(zip);
  if (drawings.length || wb.worksheets.some((ws) => ws.getImages().length)) {
    zip ??= await JSZip.loadAsync(buffer);
    await writeCharts(zip, drawings);
  }
  if (pivots) {
    zip ??= await JSZip.loadAsync(buffer);
    await writePivots(zip, wb, pivots);
  }
  return zip ? zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }) : buffer;
}

async function readRanges(zip) {
  const drawings = new Map();
  const paths = new Map();
  const sheets = new Map();
  let featurePath;
  await scan(zip.file("xl/_rels/workbook.xml.rels"), (tag, a) => {
    if (tag !== "Relationship" || a.TargetMode === "External" || !a.Target) return;
    const path = posix.resolve("/xl", a.Target).slice(1);
    if (a.Type === featureRelation && /^xl\/featurePropertyBag\/[^/]+\.xml$/i.test(path)) featurePath = path;
    if (/^xl\/worksheets\/[^/]+\.xml$/.test(path)) paths.set(a.Id, path);
  });
  const checkboxes = await checkboxStyles(zip, featurePath);
  const theme = await sparkTheme(zip);
  await scan(zip.file("xl/workbook.xml"), (tag, a) => {
    if (tag === "sheet") sheets.set(a.name, paths.get(a["r:id"]));
  });

  const rules = new Map();
  const onlyBars = new Map();
  for (const [sheet, path] of sheets) {
    if (!path) continue;
    const out = [];
    const links = [...(await partLinks(zip, path)).values()];
    const resources = { path, links };
    const views = links.find((link) => link.kind === "namedSheetView");
    if (views) resources.views = await readViews(zip, views.path);
    const filter = filterReader();
    const sparks = sparkReader(sheet, theme);
    drawings.set(sheet, resources);
    let current, field, priority, controls = false;
    await scan(zip.file(path), (tag, a) => {
      if (tag === "worksheet") {
        controls = a["xmlns:pac"] === controlNS;
        if (a["xmlns:pacp"] === pivotNS && a["pacp:pivots"]?.length <= 1048576) resources.pivots = a["pacp:pivots"];
      }
      filter.open(tag, a, controls);
      sparks.open(tag, a);
      if (tag === "c" && a.r && a.s != null && checkboxes.has(Number(a.s))) (resources.checks ??= []).push(a.r);
      if (tag === "hyperlink" && a.ref && (!resources.hyperlinks || resources.hyperlinks.length < 65530))
        (resources.hyperlinks ??= []).push({ ref: a.ref, location: a.location, rel: a["r:id"] });
      if (tag === "drawing" && a["r:id"]) resources.id = a["r:id"];
      // Excel 用值元数据 vm 标记单元格图片。动态数组使用的 cm 是另一套索引。
      if (tag === "c" && a.t === "e" && a.r && /^[1-9]\d{0,6}$/.test(a.vm)) {
        (resources.richCells ??= new Map()).set(a.r.toUpperCase(), Number(a.vm));
      }
      if (tag === "cfRule") priority = Number(a.priority);
      if (tag === "dataBar" && priority && (a.showValue === "0" || a.showValue === "false")) {
        if (!onlyBars.has(sheet)) onlyBars.set(sheet, new Set());
        onlyBars.get(sheet).add(priority);
      }
      if (tag === "dataValidation") {
        current = { ...a, formula1: "", formula2: "", sqref: a.sqref ?? "", pac: null };
        const extra = a["pac:control"];
        if (controls && extra && extra.length <= 1048576) {
          try { current.pac = JSON.parse(extra); } catch { /* 仍使用标准校验 */ }
        }
      }
      if (!current) return;
      if (tag === "formula1" || tag === "formula2" || tag === "sqref") field = tag;
    }, (tag) => {
      filter.close(tag);
      sparks.close(tag);
      if (tag === field) field = null;
      if (tag === "dataValidation" && current) {
        if (current.sqref && current.formula1) out.push(current);
        current = null;
      }
    }, (s) => {
      sparks.text(s);
      if (current && field) current[field] += s;
    });
    resources.sparklines = sparks.lines;
    resources.filter = filter.result();
    if (out.length) rules.set(sheet, out);
  }
  return { rules, onlyBars, drawings };
}

export async function readWorkbookRules(zip, sheets, wb) {
  const { rules, onlyBars, drawings } = await readRanges(zip);
  await restoreFilters(zip, sheets, drawings);
  const date1904 = wb.properties.date1904;
  for (const sheet of sheets) {
    const ws = wb.getWorksheet(sheet.name);
    restoreSparklines(sheet, drawings.get(sheet.name)?.sparklines);
    await restoreCellLinks(zip, sheets, sheet, drawings.get(sheet.name));
    if (ws) readConditionalFormats(sheet, ws, onlyBars.get(sheet.name));
  }
  const options = new Map();
  const formatted = new Map();
  let computed;
  const parse = (sheet, v) => {
    const strict = flag(v.showErrorMessage) && (!v.errorStyle || v.errorStyle === "stop");
    const common = { strict, ...(flag(v.showInputMessage) && v.prompt ? { help: v.prompt } : {}) };
    if (v.type === "list") {
      const formula = v.formula1.trim().replace(/^=/, "");
      const result = { kind: "list", ...common, hideArrow: flag(v.showDropDown), noColor: true };
      let labels;
      if (formula.startsWith('"') && formula.endsWith('"')) {
        labels = [...new Set(formula.slice(1, -1).replaceAll('""', '"').split(",").map((s) => s.trim()).filter(Boolean))];
      } else {
        const address = formula;
        const bang = address.lastIndexOf("!");
        const ref = address.slice(bang + 1);
        const bounds = boundedRange(ref);
        const resolved = validationSource({ sheets }, sheet, address.slice(0, bang + 1) + (bounds ? formatRange(bounds) : ref));
        if (!resolved) return null;
        const { source, target } = resolved;
        const key = target.id + ":" + formatRange(resolved.bounds);
        if (!options.has(key)) {
          computed ??= evaluateWorkbook(sheets);
          if (!formatted.has(target)) formatted.set(target, { ...computed.spills[target.name], ...computed.values[target.name] });
          options.set(key, listSourceValues(target, formatted.get(target), resolved.bounds));
        }
        labels = options.get(key);
        result.source = source;
      }
      const colors = new Map();
      if (v.errorTitle === "PAC 多选列表") result.multiple = true;
      if (Array.isArray(v.pac?.colors)) {
        for (const pair of v.pac.colors) {
          if (Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string" && /^#[0-9a-f]{6}$/i.test(pair[1]))
            colors.set(pair[0], pair[1]);
        }
        result.noColor = v.pac.noColor !== false;
        result.multiple = v.pac.multiple === true;
      }
      result.options = labels.map((value) => ({ value, color: colors.get(value) ?? "" }));
      return result;
    }
    if (v.type === "custom" && (v.pac?.boolean === true || v.errorTitle === "PAC 布尔复选框")) {
      const first = boundedRange(v.sqref.trim().split(/\s+/)[0]);
      if (first) {
        const cell = formatRange(first).split(":")[0];
        const formula = v.formula1.trim().replace(/^=/, "").replaceAll("$", "").replaceAll(" ", "").toUpperCase();
        if (formula === `OR(ISLOGICAL(${cell}),${cell}=0,${cell}=1)`) return { kind: "checkbox", valueType: "boolean", ...common };
      }
    }
    const op = pacOperator.get(v.operator || "between");
    if (!op || !["decimal", "whole", "date", "textLength"].includes(v.type)) return null;
    const args = /between/i.test(op) ? [v.formula1, v.formula2] : [v.formula1];
    if (args.some((s) => !s.trim() || !Number.isFinite(Number(s)))) return null;
    const rule = { kind: v.type === "whole" || v.type === "decimal" ? "number" : v.type, op, ...common };
    if (rule.kind === "number") rule.integer = v.type === "whole";
    const offset = rule.kind === "date" && date1904 ? 1462 : 0;
    rule.a = Number(args[0]) + offset;
    if (args.length === 2) rule.b = Number(args[1]) + offset;
    if (rule.integer && op === "between" && rule.a === 0 && rule.b === 1 && (v.pac?.checkbox === true || v.errorTitle === "PAC 复选框"))
      return { kind: "checkbox", ...common };
    if (rule.kind === "date" && v.pac?.picker === false) rule.picker = false;
    if (op === "between" && ((rule.kind === "number" && rule.a === -1e307 && rule.b === 1e307) ||
      (rule.kind === "date" && rule.a === 1 && rule.b === 2958465))) {
      rule.op = "valid";
      delete rule.a;
      delete rule.b;
    }
    return rule;
  };

  for (const sheet of sheets) for (const v of rules.get(sheet.name) ?? []) {
    const rule = parse(sheet, v);
    if (!rule) continue;
    for (const ref of v.sqref.trim().split(/\s+/)) {
      const bounds = boundedRange(ref);
      if (!bounds) continue;
      sheet.validations.push({ id: uid("v"), range: formatRange(bounds), rule });
    }
  }
  for (const sheet of sheets) restoreCheckboxes(sheet, drawings.get(sheet.name)?.checks);
  return drawings;
}
