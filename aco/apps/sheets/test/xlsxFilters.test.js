import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import { fromXlsx, toXlsx } from "../src/server/io.js";
import { filterHiddenRows, newSheet } from "../src/shared/model.js";
import { formatValue } from "../src/shared/format.js";

const path = "xl/worksheets/sheet1.xml";
const hidden = (s) => [...filterHiddenRows(s, s.cells, (v, ref) => formatValue(v, s.styles[ref]?.nf))];
const bytes = (zip) => zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
const standard = (xml) => xml.replace(/ pac:[a-z]+="[^"]*"/g, "");

test("筛选导出采用 Excel 原生选值、双条件、颜色和列相对编号，清除后只保留手动隐藏", async () => {
  const s = newSheet("采购");
  s.cells = {
    B2: "部门", B3: "门店", B4: "运营", B5: "研发", B6: "门店", B7: "门店",
    C2: "金额", C3: 2, C4: 3, C5: 1, C6: 6, C7: 7,
    D2: "类型", D3: "试用", D4: "锁定", D5: "使用", D6: "待定", D7: "退回",
    E2: "标色", E3: 1, E4: 1, E5: 1, E6: 1, E7: 1,
  };
  s.styles = { E3: { bg: "#22bb22" }, E4: { bg: "#22bb22" }, E5: { bg: "#22bb22" }, E6: { bg: "#3355ff" } };
  s.hiddenRows = [4];
  s.filter = { range: "B2:E7", criteria: {
    1: { values: ["运营"] }, 2: { cond: { op: "between", a: "2", b: "6" } },
    3: { cond: { op: "contains", a: "用", join: "or", second: { op: "startsWith", a: "待" } } },
    4: { color: { kind: "bg", value: "#22bb22" } },
  } };
  const out = await toXlsx({ sheets: [s] });
  const zip = await JSZip.loadAsync(out);
  const xml = await zip.file(path).async("string");
  assert.match(xml, /<sheetPr filterMode="1"/);
  assert.match(xml, /<filterColumn colId="0"[^>]*><filters><filter val="门店"\/><filter val="研发"\/>/);
  assert.match(xml, /<customFilters and="1"><customFilter operator="greaterThanOrEqual" val="2"\/>/);
  assert.match(xml, /<colorFilter dxfId="\d+" cellColor="1"\/>/);
  assert.match(await zip.file("xl/workbook.xml").async("string"), /_xlnm\._FilterDatabase/);
  assert.equal((xml.match(/<row [^>]*hidden="1"/g) ?? []).length, 4);
  const [restored] = await fromXlsx(out);
  assert.deepEqual(restored.filter, s.filter);
  assert.deepEqual(hidden(restored), [3, 4, 5, 6]);
  restored.filter = null;
  assert.deepEqual(restored.hiddenRows, [4]);
  zip.file(path, standard(xml));
  const [native] = await fromXlsx(await bytes(zip));
  assert.deepEqual(hidden(native), [3, 4, 5, 6]);
  assert.equal(native.filter.criteria[4].color.value, "#22bb22");
  // 保留了扩展的第三方编辑器修改了标准筛选，不能以旧设置覆盖。
  zip.file(path, xml.replace('operator="greaterThanOrEqual" val="2"', 'operator="greaterThanOrEqual" val="3"'));
  const [changed] = await fromXlsx(await bytes(zip));
  assert.equal(changed.filter.criteria[2].cond.a, "3");
  assert.deepEqual(hidden(changed), [2, 3, 4, 5, 6]);
});

test("日期筛选保留日分组和动态条件，文本通配符按字面转义，命名区域不会展开整张表", async () => {
  const a = newSheet("发货 日"), b = newSheet("邮件"), c = newSheet("计划");
  a.cells = { A1: "日期", A2: 46371.25, A3: 46372.75, A4: 46373.75, B5: "空白" };
  a.styles = { A2: { nf: "yyyy-mm-dd" }, A3: { nf: "yyyy-mm-dd" }, A4: { nf: "yyyy-mm-dd" } };
  a.filter = { range: "A1:B5", criteria: { 0: { values: ["2026-12-16"] } } };
  a.hiddenRows = [3];
  b.cells = { A1: "项目", A2: "进度*?", A3: "x", A4: "优先 003", A5: "进度" };
  b.filter = { range: "A1:A5", criteria: { 0: { cond: { op: "endsWith", a: "*?", join: "or", second: { op: "startsWith", a: "优先" } } } } };
  c.cells = { A1: "计划日期", A2: 46800 };
  c.filter = { range: "A1:B2", criteria: { 0: { cond: { op: "thisMonth", date: true } } } };
  const zip = await JSZip.loadAsync(await toXlsx({ sheets: [a, b, c] }));
  const xml = await Promise.all([1, 2, 3].map((n) => zip.file("xl/worksheets/sheet" + n + ".xml").async("string")));
  assert.match(xml[0], /<dateGroupItem year="2026" month="12" day="15" dateTimeGrouping="day"/);
  assert.match(xml[0], /<filters blank="1">/);
  assert.match(xml[1], /val="\*~\*~\?"/);
  assert.match(xml[2], /<dynamicFilter type="thisMonth"\/>/);
  xml.forEach((s, i) => zip.file("xl/worksheets/sheet" + (i + 1) + ".xml", standard(s)));
  const metadata = await zip.file("xl/workbook.xml").async("string");
  zip.file("xl/workbook.xml", metadata.replace("$A$1:$B$5", () => "$A$1:$ALL$100000"));
  const [x, y, z] = await fromXlsx(await bytes(zip));
  assert.deepEqual(hidden(x), [2]);
  assert.deepEqual(x.hiddenRows, [3]);
  assert.deepEqual(y.filter, b.filter);
  assert.deepEqual(hidden(y), [2, 4]);
  assert.deepEqual(z.filter, c.filter);
});

const viewFile = "xl/namedSheetViews/namedSheetView1.xml";
const relation = "xl/worksheets/_rels/sheet1.xml.rels";
test("Excel 命名视图独立于共享筛选，保留相对列、色值、批注和空视图，使用导回时的原生条件", async () => {
  const s = newSheet("运营");
  s.cells = { B2: "渠道", B3: "网点", B4: "上门", B5: "上门", C2: "数量", C3: 5, C4: 8, C5: 4 };
  s.styles = { B4: { fc: "#bb3344" } };
  s.comments = { B3: { items: [{ text: "核对", author: "同事" }] } };
  s.hiddenRows = [4];
  s.filter = { range: "B2:C5", criteria: { 1: { values: ["网点"] } } };
  s.filterViews = [
    { id: "local-id", name: '红字 & "<5>"', range: "B2:C5", criteria: {
      1: { color: { kind: "fc", value: "#bb3344" } }, 2: { cond: { op: "gt", a: 6 } },
    } },
    { id: "empty-id", name: "暂存", range: "C2:C5", criteria: {} },
  ];
  const out = await toXlsx({ sheets: [s] });
  const zip = await JSZip.loadAsync(out);
  const raw = await zip.file(viewFile).async("string");
  assert.doesNotMatch(raw, /local-id|empty-id/);
  assert.match(raw, /<columnFilter colId="1"/);
  assert.match(raw, /<dxf><font xmlns="[^"]+"><color rgb="FFBB3344"/);
  assert.match(await zip.file("[Content_Types].xml").async("string"), /namedsheetviews\+xml/);
  const links = await zip.file(relation).async("string");
  assert.match(links, /relationships\/namedSheetView/);
  assert.match(links, /relationships\/comments/);
  const ids = [...links.matchAll(/\bId="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  const auto = /<autoFilter [^>]+xr:uid="([^"]+)"/.exec(await zip.file(path).async("string"));
  assert.equal(auto[1], /filterId="([^"]+)"/.exec(raw)[1]);
  const [copy] = await fromXlsx(out);
  assert.deepEqual(copy.hiddenRows, [4]);
  assert.deepEqual(copy.filter, s.filter);
  assert.match(copy.comments.B3.items[0].text, /核对/);
  const content = ({ id, ...view }) => view;
  assert.deepEqual(copy.filterViews.map(content), s.filterViews.map(content));
  assert.notEqual(copy.filterViews[0].id, s.filterViews[0].id);
  zip.file(viewFile, raw.replace('val="6"', 'val="3"').replace("FFBB3344", "FF0000CC"));
  const [changed] = await fromXlsx(await bytes(zip));
  assert.deepEqual(changed.filterViews[0].criteria, {
    1: { color: { kind: "fc", value: "#0000cc" } }, 2: { cond: { op: "gt", a: "3" } },
  });
  zip.file(viewFile, "<namedSheetViews>");
  const [broken] = await fromXlsx(await bytes(zip));
  assert.deepEqual(broken.filterViews, []);
  assert.deepEqual(broken.filter, s.filter);
});

test("只导入内部关联的标准命名视图，隐藏和共享状态不变，忽略表对象的视图", async () => {
  const s = newSheet("采购");
  s.cells = { C1: "类别", C2: "A", C3: "B", C4: "A" };
  s.hiddenRows = [2];
  const zip = await JSZip.loadAsync(await toXlsx({ sheets: [s] }));
  const links = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId3" ' +
    'Type="http://schemas.microsoft.com/office/2019/04/relationships/namedSheetView" Target="/' + viewFile + '"/></Relationships>';
  zip.file(relation, links);
  zip.file(viewFile, '<n:namedSheetViews xmlns:n="http://schemas.microsoft.com/office/spreadsheetml/2019/namedsheetviews" ' +
    'xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><n:namedSheetView name="只看 B" id="{28B1F757-4B99-40AA-AA06-E2351FCF2E47}">' +
    '<n:nsvFilter ref="$C$1:$C$4" filterId="{B0170517-393F-447A-8894-AA5F8A612B68}"><n:columnFilter colId="0">' +
    '<n:filter colId="0"><x:filters><x:filter val="B"/></x:filters></n:filter></n:columnFilter></n:nsvFilter>' +
    '<n:nsvFilter tableId="12" ref="C1:C4"/></n:namedSheetView></n:namedSheetViews>');
  const [result] = await fromXlsx(await bytes(zip));
  assert.equal(result.filterViews.length, 1);
  assert.deepEqual(result.filterViews[0].criteria, { 2: { values: ["A"] } });
  assert.equal(result.filterViews[0].range, "C1:C4");
  assert.equal(result.filter, null);
  assert.deepEqual(result.hiddenRows, [2]);
  zip.file(relation, links.replace('Target="/', 'TargetMode="External" Target="/'));
  const [ignored] = await fromXlsx(await bytes(zip));
  assert.deepEqual(ignored.filterViews, []);
});
