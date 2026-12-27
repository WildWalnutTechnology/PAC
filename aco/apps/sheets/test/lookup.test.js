import test from "node:test";
import assert from "node:assert/strict";
import { evaluateCells, evaluateWorkbook } from "../src/shared/formula.js";

const data = {
  A1: 1, A2: 3, A3: 5,
  B1: "一", B2: "三", B3: "五",
  C1: 10, C2: 30, C3: 50,
  E1: 3, E2: 9, E3: 1,
};

test("XLOOKUP 先核对查找方向和范围，默认值只接替确实没有找到的结果", () => {
  const cells = evaluateCells({
    ...data,
    F1: '=XLOOKUP(1,A1:A3,B1:B3,"无",3,2)',
    F2: '=XLOOKUP(1,A1:A3,B1:B3,"无",0,0)',
    F3: '=XLOOKUP(1,A1:A3,B1:B2,"无")',
    F4: '=XLOOKUP(1,A1:C1,A2:B2,"无")',
    F5: '=XLOOKUP(3,不存在!A1:A3,B1:B3,"无")',
    F6: '=XLOOKUP(8,A1:A3,不存在!A1:A3,"无")',
    F7: '=XLOOKUP(8,A1:A3,B1:B3,"无")',
    F8: '=XLOOKUP(1/0,A1:A3,B1:B3,"无")',
    F9: '=XLOOKUP(3,A1:A3,B1:B3,1/0)',
    F10: '=XLOOKUP(1,A1:B3,C1:C3,"无")',
    F11: '=SUM(C1:XLOOKUP(3,A1:A3,C1:C3))',
    F12: '=XLOOKUP(1,A1:A3,B1:B3,"无",-1,-3)',
  });
  assert.deepEqual(Array.from({ length: 12 }, (_, i) => cells["F" + (i + 1)]), [
    "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!", "#REF!", "#REF!", "无", "#DIV/0!", "三", "#VALUE!", 40, "#VALUE!",
  ]);
});

test("XLOOKUP 可按一组键取回整行、整列或单项，错误和找不到的值按位置保留", () => {
  const cells = evaluateCells({
    ...data,
    G1: '=XLOOKUP(E1:E3,A1:A3,B1:C3,"查无")',
    J1: '=XLOOKUP({3,9,1},{1,3,5},{"一","三","五";10,30,50},"空")',
    G5: '=XLOOKUP({5;1/0;7;3},A1:A3,C1:C3)',
    I5: '=XLOOKUP({5,1;7,3},A1:A3,B1:B3,"空")',
    L5: '=XLOOKUP({1;3},A1:A3,B1:C3)',
    L6: "已占用",
    N1: '=XLOOKUP({5;1;3},A1:A3,B1:B3)',
    O1: '=XLOOKUP(N1#,B1:B3,A1:A3)',
    P1: '=XLOOKUP({3;9;1},A1:A3,B1:B3,E1:E3)',
  });
  const column = (name, start = 1, length = 3) => Array.from({ length }, (_, i) => cells[name + (start + i)]);
  assert.deepEqual(column("G"), ["三", "查无", "一"]);
  assert.deepEqual(column("H"), [30, "查无", 10]);
  assert.deepEqual(["J", "K", "L"].map((c) => column(c, 1, 2)), [["三", 30], ["空", "空"], ["一", 10]]);
  assert.deepEqual(column("G", 5, 4), [50, "#DIV/0!", "#N/A", 30]);
  assert.deepEqual([cells.I5, cells.J5, cells.I6, cells.J6], ["五", "一", "空", "三"]);
  assert.deepEqual([cells.L5, cells.L6], ["#SPILL!", "已占用"]);
  assert.deepEqual(column("O"), [5, 1, 3]);
  assert.deepEqual(column("P"), ["三", 9, "一"]);
});

test("二分查找的升降序、边界、重复键、通配符和近似项符合相应的顺序查找", () => {
  for (const sign of [1, -1]) {
    const keys = [1, 1, 4, 8, 8, 12, 12];
    if (sign < 0) keys.reverse();
    const cells = Object.fromEntries(keys.flatMap((n, i) => [["A" + (i + 1), n], ["B" + (i + 1), "第" + (i + 1)]]));
    let row = 0;
    for (const key of [-1, 1, 2, 4, 6, 8, 11, 12, 20]) for (const mode of [-1, 0, 1]) {
      row++;
      for (const k of [1, 2]) {
        cells[(k === 1 ? "C" : "D") + row] = `=XLOOKUP(${key},A1:A12,B1:B12,"缺",${mode},${sign * k})`;
        cells[(k === 1 ? "E" : "F") + row] = `=XMATCH(${key},A1:A12,${mode},${sign * k})`;
      }
    }
    const out = evaluateCells(cells);
    for (let i = 1; i <= row; i++) {
      assert.equal(out["D" + i], out["C" + i], "XLOOKUP " + cells["D" + i]);
      assert.equal(out["F" + i], out["E" + i], "XMATCH " + cells["F" + i]);
    }
  }
  const out = evaluateCells({
    A1: '=XLOOKUP("TO",{"af","be","to"},{"甲","乙","丙"},,0,2)',
    A2: '=XLOOKUP("a~*b",{"axb","a*b"},{1,2},,2,-2)',
    A3: '=XLOOKUP("a*",{"abc","abd"},{1,2},,2,-1)',
    A4: '=XMATCH(TRUE,{FALSE,TRUE},0,2)',
    A5: '=XMATCH("2",{1,2,3},0,2)',
    A6: '=XMATCH(0.1+0.2,{0.2,0.3,0.4},0,-1)',
    A7: '=XMATCH(0.1+0.2,{0.2,0.3,0.4},0,2)',
  });
  assert.deepEqual(Object.values(out), ["丙", 2, 2, 2, "#N/A", 2, 2]);
});

test("升序和降序二分查找只读取对数个键，整列和跨表引用不整片展开", () => {
  const n = 65536;
  for (const sign of [1, -1]) {
    let reads = 0;
    const keys = new Proxy({ ["A" + n]: sign === 1 ? n : 1 }, {
      get(target, key) {
        if (typeof key !== "string" || !/^A\d+$/.test(key)) return target[key];
        ++reads;
        const index = Number(key.slice(1));
        return sign === 1 ? index : n + 1 - index;
      },
    });
    const row = sign === 1 ? n - 5 : 6;
    const { values } = evaluateWorkbook([
      { name: "键", cells: keys },
      { name: "值", cells: { ["B" + row]: "产品" } },
      { name: "查找", cells: {
        A1: `=XLOOKUP(${n - 5},键!A:A,值!B:B,,0,${2 * sign})`,
        A2: `=XMATCH(${n - 5},键!A:A,0,${2 * sign})`,
      } },
    ]);
    assert.deepEqual(values.查找, { A1: "产品", A2: row });
    assert.ok(reads < 80, "读取键次数 " + reads);
  }
});

test("同一轮查找按工作表、方向、范围复用，下一次重算不复用旧值", () => {
  let reads = 0;
  const source = {};
  for (let r = 1; r <= 1024; r++) {
    source["A" + r] = "产品" + r;
    source["B" + r] = "价格" + r;
  }
  Object.assign(source, { A2: 0.1 + 0.2, A3: true, A4: "p4", A5: "P4", A6: "产品1024" });
  const keys = new Proxy(source, {
    get(target, key) {
      if (typeof key === "string" && /^A\d+$/.test(key)) reads++;
      return target[key];
    },
  });
  const look = {
    A1: '=VLOOKUP("产品900",数据!A1:B1024,2,0)',
    A2: '=MATCH("产品999",数据!A1:A1024,0)',
    A3: '=XLOOKUP("产品1024",数据!A:A,数据!B:B)',
    A4: '=XLOOKUP("产品1024",数据!A:A,数据!B:B,,0,-1)',
    A5: '=XMATCH(0.3,数据!A:A,0)',
    A6: '=XMATCH(TRUE,数据!A:A,0)',
    A7: '=XMATCH("true",数据!A:A,0)',
    A8: '=XLOOKUP("P4",数据!A:A,数据!B:B)',
    A9: '=MATCH("p*",数据!A7:A1024,0)',
    A10: '=XMATCH("P4",数据!A:A,0,-1)',
    A11: '=XMATCH("产品1024",数据!A7:A1024,0)',
    A12: '=XLOOKUP("产品1024",别表!A1:A1024,别表!B1:B1024)',
    A13: '=XLOOKUP("产品1024",别表!A1:A1024,别表!B1:B1024)',
  };
  for (let i = 1; i <= 100; i++) {
    const key = "产品" + (900 + i);
    look["B" + i] = i % 2 === 0 ? `=VLOOKUP("${key}",数据!A:B,2,FALSE)` : `=XLOOKUP("${key}",数据!A:A,数据!B:B)`;
  }
  const books = [{ name: "数据", cells: keys }, { name: "别表", cells: { A1: "产品1024", B1: "另一页" } }, { name: "目标", cells: look }];
  const out = evaluateWorkbook(books).values.目标;
  assert.deepEqual(Array.from({ length: 13 }, (_, i) => out["A" + (i + 1)]), [
    "价格900", 999, "价格6", "价格1024", 2, 3, "#N/A", "价格4", "#N/A", 5, 1018, "另一页", "另一页",
  ]);
  for (let i = 1; i <= 100; i++) assert.equal(out["B" + i], "价格" + (900 + i));
  assert.ok(reads < 13000, "多次正反向查找时读取 " + reads);
  source.A901 = "新编号";
  source.B902 = "新价格";
  const updated = evaluateWorkbook(books).values.目标;
  assert.deepEqual([updated.B1, updated.B2], ["#N/A", "新价格"]);
});

test("查找可读取数组展开、公式和跨列数据，重复横向查找不会横向错位", () => {
  const cells = evaluateCells({
    A1: "=SEQUENCE(1,120)",
    A2: "=SEQUENCE(1,120,2,2)",
    A3: "=HLOOKUP(64,A1:DP2,2,0)",
    A4: "=HLOOKUP(119,A1:DP2,2,0)",
    A5: "=XLOOKUP(98,A1#,A2#)",
    A6: "=MATCH(99,A1#,0)",
    A7: "=XLOOKUP(64,A1#,A2#,,0,2)",
    A8: "=HLOOKUP(22.6,A1:DP2,2)",
  });
  assert.deepEqual([cells.A3, cells.A4, cells.A5, cells.A6, cells.A7, cells.A8], [128, 238, 196, 99, 128, 44]);
});

test("批量查找空地址与空字符串含义不同，左侧结果可以复用本批次索引，缺项只读对应的默认值", () => {
  const n = 1000;
  let reads = 0, fallbacks = 0;
  const src = { B1: 1, B2: 2, B3: 0, B5: 3, F4: '=""', G4: "空字符串", G8: "空地址" };
  for (let i = 1; i <= n; i++) {
    if (i !== 4 && i !== 8) src["F" + i] = i;
    src["G" + i] ??= "商品" + i;
    src["J" + i] = "缺" + i;
  }
  src.A1 = "=XLOOKUP(B1:B1000,F1:F1000,G1:G1000,J1:J1000)";
  src.C1 = '=XLOOKUP("",F1:F1000,G1:G1000)';
  src.C2 = '=XLOOKUP("",F1:F1000,G1:G1000,,0,-1)';
  src.C3 = '=XLOOKUP(B4,F1:F1000,G1:G1000,,0,-1)';
  src.C4 = '=XLOOKUP(B4,F1:F1000,G1:G1000,,0,-1)';
  const cells = new Proxy(src, {
    get(target, key) {
      if (/^F\d+$/.test(key)) reads++;
      if (/^J\d+$/.test(key)) fallbacks++;
      return target[key];
    },
  });
  const out = evaluateCells(cells);
  assert.deepEqual([out.A1, out.A2, out.A3, out.A4, out.A5, out.A1000], [
    "商品1", "商品2", "缺3", "空字符串", "商品3", "空字符串",
  ]);
  assert.deepEqual([out.C1, out.C2, out.C3, out.C4], ["空字符串", "空字符串", "空地址", "空地址"]);
  assert.ok(reads < 8000, "查找键读取次数 " + reads);
  assert.equal(fallbacks, 2 * n + 1); // 扫描输入和汇总输出各一次，只补一格。
});

test("单值查找不妨碍数组默认值和跨表结果先展开，错误提示只用于实际出错的查找参数", () => {
  const issues = {};
  const result = evaluateWorkbook([{
    id: "s", name: "核对",
    cells: {
      A1: "=C2+D2+H2", A2: "=SUM(来源!D1#)", B1: "=XLOOKUP(3,来源!A:A,来源!B:B)",
      C1: "=XLOOKUP(9,来源!A:A,来源!B:B,{10;20})",
      D1: "=XLOOKUP({5;3},来源!A1:A3,来源!B1:B3)",
      E1: "=XLOOKUP(3,来源!A1:A3,来源!B1:B2)",
      E2: "=XLOOKUP(3,来源!A1:B1,来源!A1:C1)",
      E3: "=XLOOKUP(3,来源!A1:B3,来源!A1:C1)",
      E4: "=XMATCH(3,来源!A1:A3,-3)", E5: "=XMATCH(3,来源!A1:A3,1,0.5)",
      E6: "=SUM(E5)", E7: "=IFERROR(E5,17)", E8: "=ERROR.TYPE(E5)",
      H1: "=XMATCH(来源!D1#,来源!A1:A3)",
    },
  }, {
    id: "p", name: "来源", cells: { A1: 1, A2: 3, A3: 5, B1: 6, B2: 7, B3: 8, D1: "=SEQUENCE(2,1,3,2)" },
  }], { onFormulaError: (_id, key, error) => { issues[key] = error; } });
  const { values: { 核对: check }, spills: { 核对: extra } } = result;
  assert.deepEqual([check.A1, check.A2, check.B1, extra.C2, extra.D2, extra.H2], [30, 8, 7, 20, 7, 3]);
  assert.deepEqual([check.E6, check.E7, check.E8], ["#VALUE!", 17, 3]);
  assert.deepEqual(Object.values(issues).map((e) => e.kind), ["lookupRows", "lookupCols", "lookupVector", "matchMode", "searchMode", undefined]);
});
