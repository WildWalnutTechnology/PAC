// 通过应用自己的 Vite 加载 TypeScript，兼容不支持直接运行 TS 的 Node 版本，不启动监听端口。
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { formatRange, parseRange, refName } from "../src/shared/formula.js";
import { serialFromParts } from "../src/shared/format.js";
import { applyOp, checkValidation, newSheet, validationAt } from "../src/shared/model.js";

const vite = await createServer({
  root: fileURLToPath(new URL("..", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { Axis, SheetLayout, wrapLines } = await vite.ssrLoadModule("/src/client/layout.ts");
const { buildClip, clipRange, preparePaste, cutSourceOps } = await vite.ssrLoadModule("/src/client/clipboard.ts");
const { WorkbookController, draftForOps } = await vite.ssrLoadModule("/src/client/workbook.ts");
const { cellInfo } = await vite.ssrLoadModule("/src/client/cellData.ts");
const { normalizeFormula } = await vite.ssrLoadModule("/src/client/commands.ts");
const { autoFillEnd, computeFill, defaultFillMode } = await vite.ssrLoadModule("/src/client/fill.ts");
const { capturePaint, paintStyles } = await vite.ssrLoadModule("/src/client/painter.ts");
const { guessSeparator, planSplit, splitFields } = await vite.ssrLoadModule("/src/client/split.ts");
const { cardIndex, matchingCards } = await vite.ssrLoadModule("/src/client/CardView.tsx");
const { planPrint, outputRange, pageIndices } = await vite.ssrLoadModule("/src/client/printLayout.ts");
const { imageArea, imageSize } = await vite.ssrLoadModule("/src/client/sheetImage.ts");
const { cellImageRefs, floatingPlans, placeAsFloating, placeInCells, prepareCellPicture, toCellPlans } =
  await vite.ssrLoadModule("/src/client/imagePlacement.ts");

const { placeChart, dragObject } = await vite.ssrLoadModule("/src/client/floating.ts");

test("图片以原位置落格，合并、尺寸、重复位置与非空内容在一次编辑前判定", () => {
  const sheet = newSheet("素材", "s");
  const src = "data:image/png;base64,AAAA";
  sheet.cells.B2 = "备注";
  sheet.styles.D4 = { files: [{ id: "fa" }] };
  sheet.merges = ["C3:D3"];
  sheet.colWidths[0] = 118;
  sheet.rowHeights[3] = 28;
  const layout = new SheetLayout(sheet, sheet.cells);
  const doc = { sheets: [sheet] };
  const ctx = { layout, sheet, ctl: { doc }, sel: { ranges: [parseRange("A1:A3")] } };
  const image = (id, c, r) => ({ id, src, x: layout.cols.pos(c) + 4, y: layout.rows.pos(r) + 4, w: 180, h: 120 });
  sheet.images = [image("a", 0, 0), image("b", 1, 1), image("c", 3, 2), image("d", 2, 2),
    image("e", 2, 3), image("f", 3, 3), image("g", 1, 6)];
  const plans = toCellPlans(ctx, sheet.images);
  assert.deepEqual(plans.map((p) => p.ref), ["A1", "B2", "C3", "C3", "C4", "D4", "B7"]);
  assert.equal(plans[1].occupied, "已有内容");
  assert.equal(plans[5].occupied, "已有附件");
  assert.match(plans[3].blocked, /重叠/);
  const edits = placeInCells(ctx, plans.filter((p) => !p.blocked && !p.occupied));
  const trial = draftForOps(doc, edits);
  for (const op of edits) applyOp(trial, op);
  assert.equal(sheet.images.length, 7);
  assert.deepEqual(sheet.styles, { D4: { files: [{ id: "fa" }] } });
  const result = trial.sheets[0];
  assert.deepEqual(result.images.map((img) => img.id), ["b", "d", "f"]);
  assert.equal(result.cells.B2, "备注");
  assert.equal(result.styles.A1.img, src);
  assert.equal(result.styles.C3.img, src);
  assert.equal(result.styles.B7.img, src);
  assert.equal(result.colWidths[0], 118);
  assert.equal(result.rowHeights[3], 28);
  assert.ok(result.rowHeights[0] > 48);
  ctx.layout = new SheetLayout(result, result.cells);
  ctx.ctl.doc = trial;
  ctx.sheet = result;
  assert.deepEqual(cellImageRefs(ctx, false), ["A1"]);
  const refs = cellImageRefs(ctx, true);
  assert.equal(refs.length, 4);
  const { ops, images } = placeAsFloating(ctx, floatingPlans(ctx, refs));
  assert.equal(images[0].w, 180);
  assert.equal(images[0].h, 120);
  for (const op of ops) applyOp(trial, op);
  assert.equal(result.images.length, 7);
  assert.deepEqual(result.styles, sheet.styles);
});

test("图片预检区分外部地址、数据验证、保护和透视结果，拒绝写入无效图片尺寸", () => {
  const sheet = newSheet("素材", "s");
  const src = "data:image/png;base64,AAAA";
  const doc = { sheets: [sheet] };
  sheet.pivots = [{ out: "A1:B2" }];
  sheet.validations = [{ range: "C2", rule: { kind: "checkbox" } }];
  sheet.protected = [{ range: "D2", ownerIdentity: { kind: "user", id: "someone" } }];
  const ctx = { sheet, layout: new SheetLayout(sheet, { E2: 18 }), ctl: { doc } };
  const pic = (c, source = src) => prepareCellPicture(ctx, { c, r: 1 }, { src: source, w: 120, h: 80 });
  assert.match(pic(0).blocked, /透视/);
  assert.match(pic(2).blocked, /复选框/);
  assert.match(pic(3).blocked, /保护/);
  assert.match(pic(4).blocked, /数组公式/);
  assert.equal(pic(5, "https://example.org/photo.jpg").blocked, undefined);
  assert.equal(pic(5, "file:///image.png").blocked, "图片不可用");
  const item = { id: "i", x: 0, y: 0, w: 120, h: 80, src };
  for (const patch of [{ w: -1 }, { h: 0 }, { x: NaN }, { y: 1e10 }, { src: "about:blank" }]) {
    assert.throws(() => applyOp(doc, { type: "image", sheet: sheet.id, action: "add", item: { ...item, ...patch } }), /图片/);
  }
  assert.throws(() => applyOp(doc, { type: "setCells", sheet: sheet.id, styles: { G6: { img: "data:text/plain;base64,QQ==" } } }), /图片/);
  assert.throws(() => applyOp(doc, { type: "setStyle", sheet: sheet.id, range: "G6", patch: { img: src, imgSize: { w: -1, h: 18 } } }), /尺寸/);
  sheet.styles.F3 = { img: src, imgSize: { w: 180, h: 120 } };
  const write = { type: "setCells", sheet: sheet.id, cells: { F3: "替换" } };
  assert.throws(() => applyOp(doc, write), /单元格图片/);
  assert.throws(() => applyOp(doc, { ...write, styles: { F3: { b: true } } }), /单元格图片/);
  applyOp(doc, { ...write, styles: { F3: { img: null } } });
  assert.equal(sheet.styles.F3, undefined);
  assert.equal(sheet.cells.F3, "替换");
});

test("新图表避开侧栏、数据区和已有图表，滚动后仍落在可见区域", () => {
  const data = { x: 500, y: 1000, w: 400, h: 216 };
  const view = { x: 500, y: 1000, w: 922, h: 535 };
  const box = placeChart(view, data, []);
  assert.deepEqual(box, { x: 916, y: 1008, w: 480, h: 300 });
  const second = placeChart(view, data, [box]);
  assert.ok(second.y >= data.y + data.h && second.x < box.x);
  for (const w of [442, 350, 260]) {
    const small = placeChart({ ...view, w, h: 477 }, data, []);
    assert.ok(small.x >= view.x && small.x + small.w < view.x + w);
    assert.ok(small.y > data.y + data.h && small.y + small.h < view.y + 477);
  }
});

test("左上控制柄拖到最小尺寸和原点时保持对角固定，图片角点保持宽高比", () => {
  const box = { x: 20, y: 60, w: 480, h: 300 };
  assert.deepEqual(dragObject(box, "nw", 450, 250, false), { x: 340, y: 240, w: 160, h: 120 });
  assert.deepEqual(dragObject(box, "nw", -500, -50, false), { x: 0, y: 10, w: 500, h: 350 });
  assert.deepEqual(dragObject(box, "", -500, -500, false), { x: 0, y: 0, w: 480, h: 300 });
  const photo = dragObject(box, "nw", -500, -300, true);
  assert.ok(Math.abs(photo.w / photo.h - 1.6) < 1e-10);
  assert.equal(photo.x + photo.w, 500);
  assert.equal(photo.y + photo.h, 360);
  assert.ok(photo.x >= 0 && photo.y >= 0);
});

test("分列按字面分隔符解析引号、空字段和连续分隔符，预览与实际写入保持一致", () => {
  assert.deepEqual(splitFields('1,"A, B","转义""引号",', ",", false), ["1", "A, B", '转义"引号', ""]);
  assert.deepEqual(splitFields("1||甲||||乙", "||", true), ["1", "甲", "乙"]);
  assert.deepEqual(splitFields("1||甲||||乙", "||", false), ["1", "甲", "", "乙"]);
  assert.throws(() => splitFields('甲,"乙', ",", false), /双引号/);
  const sheet = newSheet("采购");
  sheet.cells = { A1: "编号", A2: "002，杭州，=2+2，3", A3: "003，南京，=3+3，5", A4: "不拆分", B2: "旧数据", B4: "保留" };
  const box = parseRange("A1:A4"), hidden = new Set([2]);
  const sep = guessSeparator(sheet.cells, box, hidden);
  assert.equal(sep, "，");
  const plan = planSplit(sheet, sheet.cells, box, hidden, sep, false, { 1: "skip", 3: "number" });
  assert.equal(plan.error, undefined);
  assert.equal(plan.width, 3);
  assert.equal(plan.rows, 1);
  assert.equal(plan.overwrites, 1);
  assert.deepEqual(plan.preview, [{ row: 1, fields: ["002", "杭州", "=2+2", "3.00"] }]);
  assert.deepEqual(plan.cells, { A2: "002", B2: "=2+2", C2: 3 });
  assert.deepEqual(plan.styles, { A2: { nf: "@" }, B2: { nf: "@" }, C2: { nf: "0.00" } });
  assert.equal(sheet.cells.B2, "旧数据");
});

test("分列不能越过最后一列、数组、合并区域或严格验证", () => {
  const sheet = newSheet("边界");
  sheet.cells = { A1: "北京,2", ALL2: "上海,1" };
  const plan = (range, spills) => planSplit(sheet, sheet.cells, parseRange(range), new Set(), ",", false, {}, spills);
  assert.match(plan("ALL2").error, /超出/);
  assert.match(plan("A1", new Map([["B1", "C3"]])).error, /数组/);
  sheet.merges = ["B1:B2"];
  assert.match(plan("A1").error, /合并/);
  sheet.merges = [];
  sheet.validations = [{ range: "B1", rule: { kind: "number", op: "gte", a: 8, strict: true } }];
  assert.match(plan("A1").error, /B1 不符合/);
});

test("向四个方向智能填充编号、周期、数字和日期，跳过筛选行但按实际地址平移公式", () => {
  const s = newSheet("房间");
  s.cells = { A3: "房间号-005", A4: "房间号-007", B3: "周日", B4: "周一", C3: 3, C4: 5, D3: "=C3*2", D4: "=C4*2", E3: 45678 };
  s.styles = { E3: { nf: "yyyy-mm-dd" } };
  const all = (from, to, mode = "series") => computeFill(s, parseRange(from), parseRange(to), mode, new Set([4])).cells;
  assert.deepEqual(all("A3:D4", "A3:D7"), {
    A6: "房间号-009", A7: "房间号-011", B6: "周二", B7: "周三", C6: 7, C7: 9, D6: "=C6*2", D7: "=C7*2",
  });
  assert.deepEqual(all("A3:B4", "A1:B4"), { A1: "房间号-001", A2: "房间号-003", B1: "周五", B2: "周六" });
  assert.deepEqual(all("E3", "E3:G3"), { F3: 45679, G3: 45680 });
  assert.deepEqual(all("D3", "C3:D3", "copy"), { C3: "=B3*2" });
  assert.equal(defaultFillMode(s, parseRange("C3")), "copy");
  assert.equal(defaultFillMode(s, parseRange("E3")), "series");
  assert.deepEqual(all("C3", "C3:C6", "copy"), { C4: 3, C6: 3 });
  assert.deepEqual(all("C3:C4", "C3:C6", "noformat"), { C6: 7 });
});

test("双击填充依次检查左列、右列和下方，调整填充方式不改动未选择的值或格式", () => {
  const s = newSheet("编号");
  s.cells = { B1: 7, A2: 1, A3: 1, C2: 1, C3: 1, C4: 1, B2: "=2+3" };
  s.styles = { B1: { b: true }, B2: { nf: "@" } };
  const layout = new SheetLayout(s, s.cells);
  const src = parseRange("B1"), dest = parseRange("B1:B3");
  assert.equal(autoFillEnd(layout, src), 2);
  delete s.cells.A2;
  assert.equal(autoFillEnd(layout, src), 3);
  delete s.cells.C2;
  assert.equal(autoFillEnd(layout, src), 1);
  const { cells, styles } = computeFill(s, src, dest, "format", new Set(), true);
  assert.deepEqual(cells, { B2: "=2+3", B3: null });
  assert.deepEqual(styles, { B2: { b: true, quotePrefix: true }, B3: { b: true } });
  s.validations = [{ range: "B2", rule: { kind: "number", strict: true, op: "lte", a: 3 } }];
  assert.throws(() => computeFill(s, src, dest, "copy"), /B2 不符合/);
  assert.equal(s.cells.B2, "=2+3");
});

test("格式刷保留 201 行 51 列以外的样式、空白和重复图案，跳过被筛选行", () => {
  const s = newSheet("排版");
  s.styles = { A1: { b: true }, A2: { i: true }, AZ251: { bg: "#00ff00" }, B1: { quotePrefix: true } };
  const paint = capturePaint(s, parseRange("A1:AZ251"), new Set([1]), true);
  assert.equal(paint.height, 250);
  assert.equal(paint.width, 52);
  assert.equal(paint.entries.length, 2);
  const dst = newSheet("目标");
  dst.styles = { B1: { u: true }, A3: { i: true } };
  const result = paintStyles(dst, parseRange("A1:AZ501"), new Set([2]), paint);
  assert.deepEqual(result.styles, { A1: { b: true }, B1: null, AZ251: { bg: "#00ff00" }, A252: { b: true }, AZ501: { bg: "#00ff00" } });
  const whole = parseRange("A1:ALL100000");
  const big = capturePaint(s, whole, new Set(), false);
  assert.equal(paintStyles(dst, whole, new Set(), big).styles.AZ251.bg, "#00ff00");
});

test("大范围样式清除、取消加粗和清除边框按稀疏区域处理，外侧边框只改边缘", () => {
  const s = newSheet("样式");
  const line = { c: "#aaaaaa", s: "thin" };
  s.styles = { A1: { b: true, bl: line }, ALL100000: { b: true, i: true, br: line }, AA3: { bb: line } };
  const apply = (op) => applyOp({ sheets: [s] }, { sheet: s.id, range: "A1:ALL100000", ...op });
  apply({ type: "setStyle", patch: { b: false } });
  apply({ type: "border", mode: "none" });
  assert.deepEqual(s.styles, { ALL100000: { i: true } });
  apply({ type: "border", range: "A1:C3", mode: "outer", line });
  assert.deepEqual(s.styles.A1, { bt: line, bl: line });
  assert.equal(s.styles.B2, undefined);
  assert.deepEqual(s.styles.C3, { br: line, bb: line });
  apply({ type: "border", range: "B4", mode: "none" });
  assert.equal(s.styles.B3, undefined);
  apply({ type: "setStyle", patch: { _clear: true } });
  assert.deepEqual(s.styles, {});
});

test("超大密集操作在生成地址前拒绝，不影响稀疏操作和原来的数据", () => {
  const s = newSheet("上限");
  s.styles = { A1: { b: true } };
  s.cells = { A1: 3 };
  const range = "A1:ALL100000", whole = parseRange(range), start = parseRange("A1");
  const paint = capturePaint(s, start, new Set(), false);
  assert.throws(() => paintStyles(s, whole, new Set(), paint), /范围过大/);
  assert.throws(() => computeFill(s, parseRange("A1:ALL1"), whole, "copy"), /范围过大/);
  assert.throws(() => preparePaste({ text: "册".repeat(50000), html: "" }, parseRange("A1:A200"), "values", new Set()), /20 MB/);
  const apply = (op) => applyOp({ sheets: [s] }, { sheet: s.id, range, ...op });
  assert.throws(() => apply({ type: "setStyle", ranges: ["A1", range], patch: { i: true } }), /范围过大/);
  assert.throws(() => apply({ type: "border", mode: "all" }), /范围过大/);
  assert.deepEqual(s.styles, { A1: { b: true } });
  assert.deepEqual(s.cells, { A1: 3 });
});

test("整列自适应会读取第十万行，宽度按单格计算，包含多选标签、筛选按钮和计算结果", () => {
  const s = newSheet("排版");
  s.rows = 100000;
  s.cells = { A1: "短", A100000: "最长文字在最后一行", B2: "甲,乙", C1: "负责人", D1: "合并后跨列的长标题" };
  for (let i = 3; i <= 90; i++) s.cells["B" + i] = "甲";
  s.validations = [{ range: "B2:B100000", rule: { kind: "list", multiple: true, options: [] } }];
  s.filter = { range: "C1:C2", criteria: {} };
  s.merges = ["D1:E1"];
  const layout = new SheetLayout(s, { ...s.cells, E99999: "数组溢出值" });
  const ctx = { measureText: (text) => ({ width: text.length * 10 }) };
  const cols = [parseRange("A1:B100000"), parseRange("E1:E100000"), parseRange("B1:B100000"), parseRange("C3:C4")];
  assert.deepEqual(layout.resizeIndices(cols, "col", 0), [0, 1, 4]);
  assert.deepEqual(layout.resizeIndices(cols, "col", 2), [2]);
  assert.deepEqual(layout.fitSizes("col", [0, 1, 2, 3, 4], ctx), [
    { size: 102, indices: [0] },
    { size: 70, indices: [1] },
    { size: 61, indices: [2] },
    { size: 40, indices: [3] },
    { size: 62, indices: [4] },
  ]);
});

test("自动行高和手动适应行高共用换行方式，行中遇到长单词仍继续拆分", () => {
  const ctx = { measureText: (text) => ({ width: [...text].length * 10 }) };
  assert.deepEqual(wrapLines(ctx, "前 abcdefghij", 40), ["前", "abcd", "efgh", "ij"]);
  const s = newSheet("排版");
  s.cells = { A1: "前 abcdefghij", A2: "甲\n乙", A3: "短" };
  s.styles.A1 = { wrap: "wrap" };
  s.colWidths[0] = 48;
  s.rowHeights = { 0: 120, 1: 120, 2: 120 };
  const layout = new SheetLayout(s, s.cells);
  assert.deepEqual(layout.fitSizes("col", [0], ctx), [{ size: 132, indices: [0] }]);
  assert.deepEqual(layout.fitSizes("row", [0, 1, 2, 3], ctx), [
    { size: 86, indices: [0] }, { size: 46, indices: [1] }, { size: null, indices: [2, 3] },
  ]);
});

test("导出图片裁掉外围空白并处理隐藏行、单格选区、背景和超大画布", () => {
  const s = newSheet("图", "main");
  s.cells = { D10: "单价", E12: 38 };
  s.hiddenRows = [10];
  const layout = new SheetLayout(s, s.cells);
  const area = imageArea(layout);
  assert.deepEqual(area.b, parseRange("D10:E12"));
  assert.deepEqual(imageSize(area, false), { width: 400, height: 96, scale: 2, margin: 0 });
  assert.deepEqual(imageSize(area, true), { width: 528, height: 224, scale: 2, margin: 32 });
  assert.equal(imageArea(layout, parseRange("E12")).w, 100);
  assert.throws(() => imageSize(imageArea(layout, parseRange("A11:B11")), false), /没有可见/);
  assert.throws(() => imageSize({ w: 300, h: 1000000 }, false), /过大/);
  assert.ok(imageSize({ w: 800, h: 11200 }, true).height <= 16384);
});

test("外部应用读取合并的 HTML 单元格、转义文字和换行，按值粘贴不会把文本变成公式", () => {
  const s = newSheet("复制");
  s.cells = { A1: "<A>\n&B", C1: 3, C2: 4, A3: 5 };
  s.merges = ["A1:B2"];
  const clip = buildClip(s, s.cells, parseRange("A1:C3"), false, new Set());
  assert.match(clip.html, /rowspan="2" colspan="2">&lt;A&gt;<br>&amp;B<\/td>/);
  assert.equal(clip.html.match(/<td/g).length, 6);
  assert.equal(clip.text, '"<A>\n&B"\t\t3\n\t\t4\n5\t\t');
  const filtered = buildClip(s, s.cells, parseRange("A1:C3"), false, new Set([1]));
  assert.doesNotMatch(filtered.html, /rowspan|colspan/);
  const paste = (text, mode) => preparePaste({ text, html: "" }, parseRange("A1"), mode, new Set());
  assert.equal(paste("=1+1", "values").cells.A1, '="=1+1"');
  assert.equal(paste("=1+1", "all").cells.A1, "=1+1");
});

test("在解析或替换剪贴板前按 UTF-8 字节数检查超大的中英文数据", () => {
  const s = newSheet("复制");
  s.cells = { A1: "表".repeat(1400000) };
  assert.throws(() => buildClip(s, s.cells, parseRange("A1"), false, new Set()), /4 MB/);
  for (const value of [{ text: "x".repeat(4194305), html: "" }, { text: "", html: s.cells.A1 }]) {
    assert.throws(() => preparePaste(value, parseRange("A1"), "all", new Set()), /4 MB/);
  }
});

test("按可见行列分页，重复冻结表头而不遗漏数据，合并区域尽可能不跨页", () => {
  const s = newSheet("打印", "main");
  s.frozen.rows = 1;
  s.hiddenRows = [2, 4, 6];
  s.hiddenCols = [1];
  s.merges = ["D42:D45"];
  s.cells = { A1: "列名", C2: "隐藏", D120: 120 };
  s.filter = { range: "A1:D120", criteria: { 2: { values: ["隐藏"] } } };
  const layout = new SheetLayout(s, { ...s.cells, E130: 100 });
  const range = outputRange(layout);
  assert.deepEqual(range, parseRange("A1:E130"));
  const settings = { paper: "A4", landscape: false, margin: 12, scale: "fit", title: true, pageNumber: true, repeat: true };
  const plan = planPrint(layout, range, settings);
  assert.equal(plan.count, 4);
  const visible = [];
  for (let i = 0; i < plan.count; i++) {
    const { row, col, repeat } = plan.page(i);
    assert.equal(col.count, 4);
    assert.equal(repeat?.count, i ? 1 : undefined);
    assert.ok((row.size + (repeat?.size ?? 0)) * plan.scale <= plan.height - 2 * plan.margin - 62);
    visible.push(...layout.rows.visibleIn(row.first, row.last));
    assert.ok(row.last < 41 || row.last >= 44);
  }
  assert.deepEqual(visible, [...layout.rows.visibleIn(0, 129)]);
  assert.equal(visible.length, 126);
  const selected = planPrint(layout, parseRange("C90:D120"), settings);
  assert.equal(selected.count, 1);
  assert.equal(selected.page(0).col.first, 2);
  assert.equal(selected.page(0).repeat, null);
  assert.equal(planPrint(layout, parseRange("B2:B5"), settings).count, 0);
});

test("打印页码去重、排序、拒绝空页和超大页码，整表输出包含浮动内容与合并的空白格", () => {
  assert.deepEqual(pageIndices("4, 1-2，2", 7, 5).pages, [0, 1, 3]);
  assert.deepEqual(pageIndices("", 2, 5).pages, [0, 1]);
  for (const input of ["0", "2-", "3-1", "0.1", "1,9", "1-9999999999999"]) assert.ok(pageIndices(input, 7, 5).error);
  assert.ok(pageIndices("", 10000000, 5).error);
  const s = newSheet("图片", "main");
  s.merges = ["A1:B4"];
  s.styles = { B9: { bg: "#333333" } };
  s.images = [{ id: "image", x: 200, y: 150, w: 150, h: 60 }];
  const layout = new SheetLayout(s, { A1: 50 });
  assert.deepEqual(outputRange(layout), parseRange("A1:D9"));
  assert.deepEqual(outputRange(layout, parseRange("C5:D8")), parseRange("C5:D8"));
});

test("卡片索引跳过隐藏行列，包含计算结果，搜索使用显示格式且新增不会覆盖隐藏记录", () => {
  const s = newSheet("订单", "main");
  s.cells = { A1: "城市", B1: "金额", C1: "内部", A2: "上海", A3: "杭州", B4: 0.25, C5: "不显示", A6: "隐藏记录" };
  s.hiddenCols = [2];
  s.hiddenRows = [2, 5, 6];
  s.styles = { B4: { nf: "0%" } };
  const layout = new SheetLayout(s, { ...s.cells, B5: "跨表汇总" });
  const index = cardIndex(layout);
  assert.deepEqual(index, { rows: [1, 3, 4], cols: [0, 1], next: 7 });
  assert.deepEqual(matchingCards(layout, index.rows, "25%"), [3]);
  assert.deepEqual(matchingCards(layout, index.rows, "跨表"), [4]);
  assert.deepEqual(matchingCards(layout, index.rows, "不显示"), []);
  assert.deepEqual(matchingCards(layout, index.rows, "杭州"), []);
});

test("公式纠正只改写函数和引用，保留带引号的表名、文件 ID 和文本", () => {
  assert.equal(normalizeFormula('=importrange("wb_abc123-x9","Sheet1!a1")'), '=IMPORTRANGE("wb_abc123-x9","Sheet1!a1")');
  assert.equal(normalizeFormula("=sum('q1 (''abc2'!$a1:b$4"), "=SUM('q1 (''abc2'!$A1:B$4)");
  assert.equal(normalizeFormula('=concat("编号 abc123 (""b1""",a1,"x2'), '=CONCAT("编号 abc123 (""b1""",A1,"x2")');
  assert.equal(normalizeFormula("=sum(q1!a1,LOG10(b2),$c$3"), "=SUM(q1!A1,LOG10(B2),$C$3)");
});

test("固化跨表公式时只读取本条公式的实际输出，避免误取相邻数据，拒绝覆盖报错的引用", (t) => {
  const ctl = new WorkbookController("target");
  const sheet = newSheet("汇总", "dest");
  ctl.doc = { sheets: [sheet] };
  t.mock.method(ctl, "loadImports", async () => true); // 只使用固定的离线数据，不启动轮询
  ctl.imports.set("src", { sheets: [{ name: "清单", rows: 2, cols: 2 }], values: { 清单: { A1: 7, A2: 3, B1: 1, B2: 4 } } });
  sheet.cells = {
    A1: '=IMPORTRANGE("src", "清单!A:B")',
    C1: "=SEQUENCE(3,2)",
    A3: '=SUM(IMPORTRANGE("src", "清单!A1:B2"))',
    F1: '=IMPORTRANGE("src", "清单!A1:B2")',
    G2: "占位",
    F3: '=IMPORTRANGE("missing", "清单!A1")',
  };
  ctl.recompute();
  assert.deepEqual(ctl.importSnapshot("dest", "A1"), { A1: 7, A2: 3, B1: 1, B2: 4 });
  assert.deepEqual(ctl.importSnapshot("dest", "A3"), { A3: 15 });
  assert.throws(() => ctl.importSnapshot("dest", "F1"), /原公式已保留/);
  assert.throws(() => ctl.importSnapshot("dest", "F3"), /原公式已保留/);
});

test("复制完整数组保留公式，复制局部、按值粘贴、转置和筛选后使用所有对应结果", () => {
  const ctl = new WorkbookController("test");
  const sheet = newSheet("样例", "src");
  sheet.cells = { A1: "=SEQUENCE(3,2)" };
  ctl.doc = { sheets: [sheet] };
  const values = ctl.valuesOf("src");
  const range = clipRange(sheet, values, { c0: 0, r0: 0, c1: 1, r1: sheet.rows - 1 });
  assert.deepEqual(range, parseRange("A1:B3"));
  assert.deepEqual(clipRange(sheet, values, parseRange("A1:C5")), parseRange("A1:C5"));
  const copy = (r, hidden = [], cut = false) => buildClip(sheet, values, parseRange(r), cut, new Set(hidden), ctl.spillsFor(values));
  const paste = (data, mode = "all", transpose = false) => preparePaste(data, parseRange("C5"), mode, new Set(), transpose).cells;
  const full = copy("A1:B3");
  assert.equal(full.text, "1\t2\n3\t4\n5\t6");
  assert.equal(paste(full).C5, "=SEQUENCE(3,2)");
  assert.equal(paste(full).D6, null);
  assert.deepEqual(paste(full, "values"), { C5: 1, D5: 2, C6: 3, D6: 4, C7: 5, D7: 6 });
  assert.deepEqual(paste(full, "all", true), { C5: 1, C6: 2, D5: 3, D6: 4, E5: 5, E6: 6 });
  assert.deepEqual(paste(copy("A1:B3", [1])), { C5: 1, D5: 2, C6: 5, D6: 6 });
  assert.deepEqual(paste(copy("B1:B2")), { C5: 2, C6: 4 });
  assert.deepEqual(paste(copy("A1")), { C5: "=SEQUENCE(3,2)" });
  assert.throws(() => copy("B1:B2", [], true), /不能剪切数组/);
});

test("粘贴值和断开引用保留等号开头的文本，不能把结果当作新公式执行", () => {
  const ctl = new WorkbookController("test");
  const sheet = newSheet("进度", "src");
  sheet.cells = { A1: '="=SUM(1,2)&""q1"""' };
  ctl.doc = { sheets: [sheet] };
  const values = ctl.valuesOf("src");
  const clip = buildClip(sheet, values, parseRange("A1"), false, new Set());
  const { cells } = preparePaste(clip, parseRange("B1"), "values", new Set());
  assert.equal(cells.B1, ctl.importSnapshot("src", "A1").A1);
  sheet.cells = cells;
  ctl.recompute();
  assert.equal(ctl.valuesOf("src").B1, '=SUM(1,2)&"q1"');
});

test("数组扩大显示行列时不回写工作表，收起后恢复原大小", () => {
  const ctl = new WorkbookController("test");
  const sheet = newSheet("明细", "source");
  ctl.doc = { sheets: [sheet] };
  sheet.cells = { T2: "=SEQUENCE(501,2)" };
  assert.equal(ctl.displaySheet("source").rows, 502);
  assert.equal(ctl.displaySheet("source").cols, 21);
  assert.equal(ctl.valuesOf("source").U502, 1002);
  assert.equal(ctl.sheet("source").rows, 200);
  assert.equal(ctl.sheet("source").cols, 20);
  sheet.cells = {};
  ctl.recompute();
  assert.equal(ctl.displaySheet("source"), sheet);
  assert.equal(ctl.inflightCount(), 0);
});

test("写时复制隔离单元格、边框、尺寸和筛选条件，旧版本与无关工作表不受影响", () => {
  const sheet = newSheet("源表", "s1");
  sheet.cells = { A1: "原值", B1: "标题" };
  sheet.styles = { A1: { b: true } };
  sheet.filter = { range: "A1:B9", criteria: {} };
  const doc = { sheets: [newSheet("s1", "other"), sheet] };
  const before = structuredClone(doc);
  const ops = [
    { type: "setCells", sheet: "s1", cells: { A1: 20 } },
    { type: "border", sheet: "s1", range: "A1:B2", mode: "all" },
    { type: "filterCriteria", sheet: "s1", col: 1, criteria: { values: ["隐藏"] } },
    { type: "resize", sheet: "s1", axis: "row", indices: [1], size: 62 },
  ];
  const trial = draftForOps(doc, ops);
  for (const op of ops) applyOp(trial, op);
  assert.deepEqual(doc, before);
  assert.equal(trial.sheets[0], doc.sheets[0]);
  assert.equal(trial.sheets[1].cells.A1, 20);
  assert.equal(trial.sheets[1].rowHeights[1], 62);
  assert.equal(draftForOps(doc, [{ type: "freeze", sheet: "s1", rows: 1 }]).sheets[1].cells, sheet.cells);
});

test("协作重放只接受连续的已提交修改，更新公式和换行检测，错误和版本间隙回退整表读取", () => {
  const sheet = newSheet("明细", "s1");
  sheet.cells = { A1: 2, B1: 4 };
  const ctl = new WorkbookController("sync");
  ctl.base = ctl.doc = { id: "sync", sheets: [sheet], version: 1 };
  ctl.recompute();
  let fetched = 0;
  ctl.refresh = () => { fetched++; };
  const change = (version, cells, more = []) => ctl.remoteChange({
    id: "sync", version, source: "ui", updatedAt: new Date().toISOString(),
    ops: [{ type: "setCells", sheet: "s1", cells }, ...more],
  });
  change(2, { B1: 6 });
  assert.equal(ctl.valuesOf("s1").B1, 6);
  assert.equal(sheet.cells.B1, 4);
  change(3, { C1: "=A1+B1", C2: "第一行\n第二行" });
  assert.deepEqual(cellInfo(ctl.doc.sheets[0].cells).multiline, ["C2"]);
  assert.equal(ctl.valuesOf("s1").C1, 8);
  change(4, { B1: 9 });
  assert.equal(ctl.valuesOf("s1").C1, 11);
  assert.equal(fetched, 0);
  change(4, { A1: -5 });
  change(6, { A1: 0 });
  assert.equal(fetched, 1);
  change(5, { A1: 0 }, [{ type: "setCells", sheet: "missing", cells: { A2: 0 } }]);
  assert.equal(fetched, 2);
  change(5, { A1: 0 }, [{ type: "deleteRows", sheet: "s1", index: 0, count: 1 }]);
  assert.equal(fetched, 3);
  ctl.pending = [{ ops: [] }];
  change(5, { A1: 0 });
  assert.equal(fetched, 4);
  assert.equal(ctl.base.version, 4);
  assert.equal(ctl.doc.sheets[0].cells.A1, 2);
});

test("从无公式工作簿进入跨表公式时重新计算，临时筛选不改共享结果或文档", () => {
  const data = newSheet("明细", "src");
  const report = newSheet("报表", "report");
  data.cells = { A1: "部门", A2: "研发", A3: "市场", B2: 3, B3: 5 };
  data.filter = { range: "A1:B3", criteria: {} };
  const ctl = new WorkbookController("test");
  ctl.doc = { sheets: [data, report] };
  ctl.recompute();
  assert.equal(ctl.valuesOf("src"), data.cells);
  const ops = [{ type: "setCells", sheet: "report", cells: { A1: "=SUBTOTAL(9,明细!B2:B3)", B1: "=A1*2" } }];
  ctl.doc = draftForOps(ctl.doc, ops);
  applyOp(ctl.doc, ops[0]);
  ctl.recompute();
  assert.deepEqual(ctl.valuesOf("report"), { A1: 8, B1: 16 });
  const local = new Map([["src", { range: "A1:B3", criteria: { 0: { values: ["市场"] } } }]]);
  assert.deepEqual(ctl.valuesForView("report", local, null), { A1: 3, B1: 6 });
  assert.deepEqual(data.filter.criteria, {});
  assert.deepEqual(ctl.valuesOf("report"), { A1: 8, B1: 16 });
  assert.equal(ctl.inflightCount(), 0);
});

test("行列定位跳过首尾和中间的连续隐藏区，前后导航可逆", () => {
  const axis = new Axis(100000, (i) => [3, 50001, 99997].includes(i) ? 25 : 0);
  assert.equal(axis.indexAt(0), 3);
  assert.equal(axis.indexAt(25, true), 3);
  assert.equal(axis.indexAt(25), 50001);
  assert.equal(axis.indexAt(75), 99997);
  assert.equal(axis.nextVisible(99997, -1), 50001);
  assert.deepEqual([...axis.visibleIn(0, 99999)], [3, 50001, 99997]);
  assert.deepEqual([...axis.visibleIn(5, 99990)], [50001]);
  assert.deepEqual([...new Axis(10, () => 0).visibleIn(0, 9)], []);
});

test("在选区内正反向 Tab 和 Enter 循环时跳过隐藏行列和合并格的从属单元格", () => {
  const sheet = newSheet("进度");
  sheet.hiddenCols = [1];
  sheet.hiddenRows = [2];
  sheet.merges = ["C1:D2", "A4:D5"];
  const layout = new SheetLayout(sheet, {});
  const bounds = parseRange("A1:D6");
  const check = (horizontal, labels) => {
    for (const dir of [1, -1]) {
      let cell = { c: 0, r: 0 };
      const visited = [];
      for (let i = 0; i < labels.length; i++) {
        visited.push(refName(cell.c, cell.r));
        cell = layout.cycleCell(bounds, cell, horizontal, dir);
      }
      assert.deepEqual(visited, dir > 0 ? labels : [labels[0], ...labels.slice(1).reverse()]);
      assert.deepEqual(cell, { c: 0, r: 0 });
    }
  };
  check(true, ["A1", "C1", "A2", "A4", "A6", "C6", "D6"]);
  check(false, ["A1", "A2", "A4", "A6", "C1", "C6", "D6"]);
});

test("筛选值菜单仅展示可见行，保留其他条件下暂时不可见的值", () => {
  const sheet = newSheet("分类");
  sheet.cells = { A2: "进行", A3: "已完成", A4: "进行", A5: "已完成", B2: "P1", B3: "P1", B4: "P2", B5: "P0" };
  sheet.filter = { range: "A1:B5", criteria: { 0: { values: ["已完成"] }, 1: { values: ["P2"] } } };
  const layout = new SheetLayout(sheet, sheet.cells);
  const { items, unavailable } = layout.filterOptions(1);
  assert.deepEqual(items, [["P1", 1], ["P2", 1]]);
  assert.deepEqual(unavailable, ["P0"]);
  assert.deepEqual([...layout.rows.visibleIn(0, 4)], [0, 1]);
});

test("筛选后复制和转置使用源行号，公式按实际目标行平移，仅粘贴值使用复制时的计算结果", () => {
  const sheet = newSheet("明细");
  sheet.cells = { B2: "隐藏", B3: "一", C3: "=B3", B4: "隐藏", B5: "二", C5: "=B5" };
  sheet.styles = { B3: { i: true }, B5: { b: true } };
  sheet.validations = [{ range: "B5", rule: { kind: "checkbox" } }];
  const values = { ...sheet.cells, C3: "一", C5: "二" };
  const data = buildClip(sheet, values, parseRange("B2:C5"), false, new Set([1, 3]));
  values.C3 = "已改变";
  assert.equal(data.text, "一\t一\n二\t二");
  const paste = (mode, transpose = false) => preparePaste(data, parseRange("E1"), mode, new Set([1]), transpose);
  const result = paste("all");
  assert.equal(result.rows, 3);
  assert.deepEqual(result.cells, { E1: "一", F1: "=E1", E3: "二", F3: "=E3" });
  assert.deepEqual(result.styles.E3, { b: true });
  assert.deepEqual(paste("values").cells, { E1: "一", F1: "一", E3: "二", F3: "二" });
  assert.deepEqual(paste("validation").rules, [
    { rule: null, ranges: ["E1:F1", "F3"] },
    { rule: { kind: "checkbox" }, ranges: ["E3"] },
  ]);
  assert.deepEqual(paste("validation", true).rules, [
    { rule: null, ranges: ["E1", "E3:F3"] },
    { rule: { kind: "checkbox" }, ranges: ["F1"] },
  ]);
  assert.deepEqual(paste("all", true).cells, { E1: "一", F1: "二", E3: "=D3", F3: "=E3" });
});

test("复选框识别 0/1 与旧布尔值，普通粘贴和反向填充保留控件、跳过已设规则的目标", () => {
  const sheet = newSheet("检查");
  sheet.cells = { A4: 0, A5: 1, B4: "选项1", B5: "选项2" };
  const check = { kind: "checkbox" };
  const list = { kind: "list", options: [{ value: "选项1" }, { value: "选项2" }] };
  sheet.validations = [
    { range: "A4:A5", rule: check }, { range: "B4:B5", rule: list },
    { range: "A1", rule: { kind: "number", op: "valid", strict: true } },
  ];
  for (const v of [0, 1, "1", "0", true, false, "true", "FALSE", null]) assert.ok(checkValidation(check, v));
  for (const v of [" ", "01", 2, "否"]) assert.equal(checkValidation(check, v), false);
  const src = parseRange("A4:B5"), dest = parseRange("A1:B5");
  const fill = computeFill(sheet, src, dest, "series", new Set([1]));
  assert.deepEqual(fill.cells, { A1: 0, A3: 1, B1: "选项1", B3: "选项2" });
  assert.deepEqual(fill.rules, [{ rule: list, ranges: ["B1", "B3"] }, { rule: check, ranges: ["A3"] }]);
  for (const mode of ["noformat", "format"]) assert.equal(computeFill(sheet, src, dest, mode).rules, undefined);
  const data = buildClip(sheet, sheet.cells, src, false, new Set());
  const paste = (mode, transpose = false) => preparePaste(data, parseRange("A1"), mode, new Set(), transpose, {}, sheet);
  assert.deepEqual(paste("all").rules, [{ rule: list, ranges: ["B1:B2"] }, { rule: check, ranges: ["A2"] }]);
  assert.deepEqual(paste("all", true).rules, [{ rule: check, ranges: ["B1"] }, { rule: list, ranges: ["A2:B2"] }]);
  assert.deepEqual(paste("validation").rules, [{ rule: check, ranges: ["A1:A2"] }, { rule: list, ranges: ["B1:B2"] }]);
  assert.equal(paste("values").rules, undefined);
});

test("跨十万行平铺验证规则只生成连续区域，隐藏行和未选中的数据保持原样", () => {
  const sheet = newSheet("登记", "one");
  const rule = { kind: "list", options: [{ value: "交付" }, { value: "审核" }] };
  sheet.validations = [{ id: "one", range: "A1:B1", rule }, { id: "two", range: "D1:F100000", rule: { kind: "checkbox" } }];
  const data = buildClip(sheet, {}, parseRange("A1:C1"), false, new Set());
  const paste = preparePaste(data, parseRange("D1:F100000"), "validation", new Set([520, 521]));
  assert.deepEqual(paste.rules, [
    { rule, ranges: ["D1:E520", "D523:E100000"] },
    { rule: null, ranges: ["F1:F520", "F523:F100000"] },
  ]);
  for (const edit of paste.rules) applyOp({ sheets: [sheet] }, { type: "validation", sheet: "one", ...edit });
  for (const row of [520, 521]) {
    for (const col of [3, 4, 5]) assert.equal(validationAt(sheet, col, row).rule.kind, "checkbox");
  }
  for (const row of [0, 519, 522, 99999]) {
    for (const col of [3, 4]) assert.deepEqual(validationAt(sheet, col, row).rule, rule);
    assert.equal(validationAt(sheet, 5, row), null);
  }
});

test("纯文本粘贴、填充和格式刷不改变等号文本和前导零，草稿重新输入不改动旧样式", () => {
  const sheet = newSheet("文本", "one");
  sheet.styles = { A1: { nf: "@" }, A2: { nf: "@" }, A3: { quotePrefix: true } };
  sheet.cells.A3 = "=7+1";
  const pasted = preparePaste({ text: "0007\n=B2", html: "" }, parseRange("A1"), "all", new Set(), false, sheet.styles);
  assert.deepEqual(pasted.cells, { A1: "0007", A2: "=B2" });
  assert.deepEqual(pasted.styles, { A1: { nf: "@" }, A2: { nf: "@" } });
  const doc = { sheets: [sheet] };
  applyOp(doc, { type: "setCells", sheet: "one", cells: pasted.cells, styles: pasted.styles, replaceStyles: true });
  const data = buildClip(sheet, sheet.cells, parseRange("A2"), false, new Set());
  assert.equal(preparePaste(data, parseRange("C4"), "all", new Set()).cells.C4, "=B2");
  assert.equal(preparePaste(data, parseRange("C4"), "formulas", new Set()).cells.C4, '="=B2"');
  const filled = computeFill(sheet, parseRange("A2"), parseRange("A2:A4"), "copy");
  assert.equal(filled.cells.A4, "=B2");
  applyOp(doc, { type: "setCells", sheet: "one", styles: { A2: { b: true } }, replaceStyles: true });
  assert.deepEqual(sheet.styles.A2, { b: true, quotePrefix: true });
  const op = { type: "setCells", sheet: "one", cells: { A3: "=7+1" } };
  const draft = draftForOps(doc, [op]);
  applyOp(draft, op);
  assert.equal(draft.sheets[0].styles.A3, undefined);
  assert.deepEqual(sheet.styles.A3, { quotePrefix: true });
});

test("剪切不清空隐藏行，协作者已改过的源单元格不能被移动", () => {
  const sheet = newSheet("源");
  sheet.cells = { A1: 1, A2: 2, A3: 3 };
  sheet.styles = { A2: { b: true }, A3: { i: true } };
  const data = buildClip(sheet, sheet.cells, parseRange("A1:A3"), true, new Set([1]));
  const { internal } = preparePaste(data, parseRange("B1"), "all", new Set());
  const ops = cutSourceOps(internal, sheet);
  const doc = { sheets: [structuredClone(sheet)] };
  for (const op of ops) applyOp(doc, op);
  assert.deepEqual(doc.sheets[0].cells, { A2: 2 });
  assert.deepEqual(doc.sheets[0].styles, { A2: { b: true } });
  sheet.cells.A3 = 9;
  assert.throws(() => cutSourceOps(internal, sheet), /A3 已更改/);
});

test("平铺保留合并区域，跨越隐藏行或工作表边界时整次粘贴失败", () => {
  const sheet = newSheet("合并");
  sheet.merges = ["A1:A2"];
  const data = buildClip(sheet, {}, parseRange("A1:A2"), false, new Set());
  const paste = (at, hidden = []) => preparePaste(data, parseRange(at), "all", new Set(hidden));
  assert.deepEqual(paste("B1:C4").merges.map((b) => formatRange(b)), ["A1:A2", "B1:B2", "A3:A4", "B3:B4"]);
  assert.throws(() => paste("A1", [1]), /跨越筛选/);
  assert.throws(() => paste("A100000"), /超出/);
});

test("替换预览不覆盖公式和透视结果，严格校验可排除，普通文本变成等号开头仍保留文本", async () => {
  const { replacementFor, replacementPlan, hitKey } = await vite.ssrLoadModule("/src/client/findReplace.ts");
  const s = newSheet("统计", "sheet");
  s.cells = { A1: "北", A2: '="北"', A3: "北", A4: "北", A5: "北", A6: "北" };
  s.pivots = [{ at: "A4", out: "A4:B5" }];
  s.protected = [{ range: "A6", owner: "负责人" }];
  s.validations = [{ range: "A3", rule: { kind: "list", options: [{ value: "北" }], strict: true } }];
  const items = Array.from({ length: 7 }, (_, r) => ({ sheetId: s.id, c: 0, r }));
  const sources = new Map([[s.id, { sheet: s, values: { ...s.cells, A2: "北", A7: "北" } }]]);
  const change = replacementFor({ sheets: [s], createdBy: { kind: "user", id: "u1" } }, { kind: "user", id: "u2" }, sources, /北/, "display", false, "=1+1");
  assert.equal(replacementPlan(items, change, new Set()).error.index, 2);
  const plan = replacementPlan(items, change, new Set([hitKey(items[2])]));
  assert.deepEqual([plan.count, plan.skipped, plan.excluded], [1, 5, 1]);
  assert.deepEqual(plan.ops[0].cells, { A1: "=1+1" });
  assert.deepEqual(plan.ops[0].styles, { A1: { quotePrefix: true } });
  assert.equal(change(items[5]).reason, "受保护");
  const regex = replacementFor({ sheets: [s] }, null, sources, /(北)/, "formula", true, "$1区");
  assert.equal(regex(items[1]).value, '="北区"');
});

test("智能填充识别跨闰年月底、固定日、季度和工作日，保留时分秒，反向同样按日历", () => {
  const s = newSheet("账期"), d = serialFromParts;
  const day = (y, m, v) => d(y, m, v, 13, 30, 15);
  s.cells = { A1: day(2024, 1, 31), A2: day(2024, 2, 29), B1: day(2024, 1, 30), B2: day(2024, 2, 29),
    C1: day(2024, 2, 29), C2: day(2024, 5, 31), D3: day(2024, 3, 31), D4: day(2024, 4, 30),
    E1: day(2024, 3, 7), E2: day(2024, 3, 8), E3: day(2024, 3, 11) };
  for (const k of Object.keys(s.cells)) s.styles[k] = { nf: "yyyy-mm-dd hh:mm:ss" };
  const fill = (from, to, mode = "series", hidden) => computeFill(s, parseRange(from), parseRange(to), mode, hidden).cells;
  assert.deepEqual(fill("A1:B2", "A1:B4"), { A3: day(2024, 3, 31), A4: day(2024, 4, 30), B3: day(2024, 3, 30), B4: day(2024, 4, 30) });
  assert.deepEqual(fill("C1:C2", "C1:C4"), { C3: day(2024, 8, 31), C4: day(2024, 11, 30) });
  assert.deepEqual(fill("D3:D4", "D1:D4"), { D2: day(2024, 2, 29), D1: day(2024, 1, 31) });
  assert.deepEqual(fill("E1:E3", "E1:E5"), { E4: day(2024, 3, 12), E5: day(2024, 3, 13) });
  assert.deepEqual(fill("E2", "E2:E5", "weekdays", new Set([3])), { E3: day(2024, 3, 11), E5: day(2024, 3, 12) });
  assert.equal(fill("A2", "A2:A6", "years").A6, day(2028, 2, 29));
});
