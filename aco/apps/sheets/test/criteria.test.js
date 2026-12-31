import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { evaluateWorkbook } from "../src/shared/formula.js";

// 对照版本：同一份源码，只关掉条件索引，全部逐格扫描。
const source = new URL("../src/shared/formula.js", import.meta.url);
const HEAD = "function criteriaHits(range, crit, target) {\n";
async function scanOnly() {
  const text = await readFile(source, "utf8");
  assert.equal(text.split(HEAD).length, 2, "找不到条件索引的入口");
  const dir = await mkdtemp(join(tmpdir(), "sheets-criteria-"));
  try {
    const file = join(dir, "formula.mjs");
    await writeFile(file, text.replace(HEAD, HEAD + "  return null;\n")
      .replace(/from "(\.\/[^"]+)"/g, (_, path) => `from "${new URL(path, source).href}"`));
    return (await import(pathToFileURL(file).href)).evaluateWorkbook;
  } finally {
    await rm(dir, { recursive: true });
  }
}
const scan = await scanOnly();
const now = new Date("2026-05-06T07:08:09Z");
const opts = { now, utcOffsetMinutes: 0 };

/** 统计读取某一列原始值的次数。 */
function counted(cells, column) {
  const count = { reads: 0 };
  const pattern = new RegExp(`^${column}\\d+$`);
  count.cells = new Proxy(cells, {
    get(target, key) {
      if (typeof key === "string" && pattern.test(key)) count.reads++;
      return target[key];
    },
  });
  return count;
}

/** 与逐格扫描比较所有结果（deepStrictEqual 按 Object.is 比较数字，要求逐位相同）。 */
function same(sheets, label) {
  const actual = evaluateWorkbook(sheets, opts);
  assert.deepStrictEqual(actual, scan(sheets, opts), label);
  return actual.values;
}

const LONG = "长".repeat(5000) + "x";
const VALUES = [
  5, "5", "5.0", " 5", "5 ", "+5", "５", "05", -5, "-5", 0, -0, "0", "-0", 0.1 + 0.2, 0.3, "0.3", "0.30000000000000004",
  1 / 3, "0.333333333333333", 1e15 + 1, 1234567890123456, "1234567890123456", 1e21, "1e21", "1E3", "1e3", 1000, "1,000",
  0.5, "50%", "50.0%", "¥5", "￥5", "$5.00", "-€5", 46148, "2026-05-06", "2026/5/6", "2026年5月6日", "5/6", "7/20/1969", "12:00", "24:00",
  "", " ", "  ", "'5", "abc", "ABC", "Abc ", " abc", "ａｂｃ", "ＡＢＣ", "É", "é", "e\u0301", "İ", "i̇", "ß", "SS", "Σ", "ς", "σ",
  "a*", "a?c", "a~*", "*", "~", "=5", "=abc", ">5", "<>5", "<>", ">=", "=", "==", "TRUE", "true", "False", true, false,
  "#N/A", "#DIV/0!", "NaN", "Infinity", "1e999", "constructor", "__proto__", LONG, LONG.toUpperCase(),
];
const TEXT_STYLE = { nf: "@" }; // 以 = 开头的文本不当作公式

test("数字、文本、日期、百分比、货币、空白和特殊字符作为条件时，与逐格扫描相同", () => {
  const cells = {}, styles = {};
  const put = (key, v) => {
    cells[key] = v;
    if (typeof v === "string" && v.startsWith("=")) styles[key] = TEXT_STYLE;
  };
  // 数据列重复两遍，中间夹空格；条件列逐个使用，再加上带「=」前缀的写法。
  for (let i = 0; i < VALUES.length * 2 + 3; i++) {
    const v = VALUES[i % (VALUES.length + 3)];
    if (v !== undefined) put("A" + (i + 1), v);
    cells["B" + (i + 1)] = i % 7 === 0 ? "文字" : (i * 0.1 + 0.7) / 3;
  }
  const end = VALUES.length * 2 + 3;
  const criteria = [...VALUES, ...VALUES.filter((v) => typeof v !== "boolean").map((v) => "=" + v)];
  criteria.forEach((v, i) => {
    const n = i + 1;
    put("D" + n, v);
    cells["E" + n] = `=COUNTIF($A$1:$A$${end},D${n})`;
    cells["F" + n] = `=SUMIF($A$1:$A$${end},D${n},$B$1:$B$${end})`;
    cells["G" + n] = `=AVERAGEIF($A$1:$A$${end},D${n},$B$1:$B$${end})`;
    cells["H" + n] = `=SUMIF($A$1:$A$${end},D${n})`;
    cells["I" + n] = `=COUNTIF(A:A,D${n})`;
  });
  const { S } = same([{ name: "S", cells, styles }], "全部取值");
  const at = (v) => S["E" + (criteria.indexOf(v) + 1)];
  // 两种精度规则必须分开：0.1+0.2 命中数字 0.3，但不命中文本 "0.3"。
  assert.equal(at("0.3"), 6);
  assert.equal(at(0.1 + 0.2), 4);
});

test("错误值、逻辑值、公式得到的空字符串、负零和错误的求和格，与逐格扫描相同", () => {
  const cells = {};
  for (let r = 1; r <= 130; r++) {
    cells["A" + r] = ["=1/0", "=NA()", '=""', "=TRUE", "=-0", "=0.1+0.2", '="a"&"B"', "k" + (r % 5), r % 5, String(r % 5)][r % 10];
    cells["B" + r] = r === 77 ? "=1/0" : r === 78 ? "文字" : r === 79 ? true : r / 7;
    cells["C" + r] = ["=1/0", '=""', "=TRUE", "=-0", "=0.3", "ab", "k2", 2, "2", "k3"][r % 10];
    cells["D" + r] = `=COUNTIF(A$1:A$130,C${r})`;
    cells["E" + r] = `=SUMIF(A$1:A$130,C${r},B$1:B$130)`;
    cells["F" + r] = `=AVERAGEIF(A$1:A$130,C${r},B$1:B$130)`;
    cells["G" + r] = `=COUNTIF(A$1:A$130,Z${r})`;
  }
  const { S } = same([{ name: "S", cells }]);
  assert.equal(S.D10, "#DIV/0!");
  assert.ok(Object.values(S).includes("#DIV/0!"));
});

test("求和区域形状不同、错位、越过数据末尾、跨表或整列时，与逐格扫描相同", () => {
  const data = {}, cells = {};
  for (let r = 1; r <= 90; r++) {
    for (const [i, c] of ["A", "B", "C", "D", "E"].entries()) data[c + r] = (r * 7 + i) % 11 === 0 ? "x" : i < 2 ? (r * (i + 3)) % 9 : r / 3 + i / 7;
  }
  const targets = ["数据!C1:C90", "数据!C1", "数据!D5:E6", "数据!C40:C200", "数据!C:C", "数据!C:E", "数据!2:2", "C1:C90", "数据!A1:B90", "数据!C99999"];
  const ranges = ["数据!A1:B90", "数据!A1:A90", "数据!A:B", "数据!A:A", "数据!1:90"];
  let n = 0;
  for (const range of ranges) for (const target of targets) for (const crit of [3, '"x"', 8, '"=4"']) {
    n++;
    cells["H" + n] = `=SUMIF(${range},${crit},${target})`;
    cells["I" + n] = `=AVERAGEIF(${range},${crit},${target})`;
    cells["J" + n] = `=COUNTIF(${range},${crit})`;
    cells["C" + n] = n / 9;
  }
  same([{ name: "汇总", cells }, { name: "数据", cells: data }]);
});

test("区域在同一轮里才算出、含自身、循环引用、动态引用或数组展开时，不留下中途的值", () => {
  const cells = {};
  for (let r = 1; r <= 100; r++) {
    cells["A" + r] = `=COUNTIF(B$1:B$100,C${r})`; // 排在来源之前
    cells["B" + r] = `=MOD(D${r}*3,7)`;
    cells["C" + r] = r % 7;
    cells["D" + r] = r % 9 === 0 ? `=E${r}+1` : r;
    cells["E" + r] = r;
    cells["F" + r] = `=COUNTIF(F$1:F$100,C${r})`; // 包含自身
    cells["G" + r] = r % 3 ? r % 4 : `=SUMIF(C$1:C$100,G${r - 1},G$1:G$100)`; // 求和区域包含自身
    cells["I" + r] = `=COUNTIF(INDIRECT("B1:B100"),C${r})+SUMIF(OFFSET(B1,0,0,100,1),C${r},D1)`;
    cells["J" + r] = `=COUNTIF(L$1:L$120,C${r})`;
    cells["K" + r] = `=SUMIF(C$1:C$100,C${r},AB$1)`; // 声明一格，实际读到 AB1:AB100
    cells["AB" + r] = r % 10 ? r : `=K${r}+1`;
  }
  cells.L1 = "=SEQUENCE(COUNTIF(C1:C100,1)+80)";
  cells.L100 = "=SEQUENCE(20,1,3)";
  cells.N1 = "=MAP(C1:C100,LAMBDA(x,COUNTIF(B1:B100,x)+COUNTIF(L1:L120,x)))";
  const { S } = same([{ name: "S", cells }]);
  assert.ok(S.A1 > 0);
  // 求和区域只声明一格，条件区域已有索引。未命中的 G50 依赖正在计算的 F1，仍须像扫描时一样算出循环引用。
  const loop = {};
  for (let r = 1; r <= 100; r++) {
    loop["C" + r] = r % 7;
    loop["D" + r] = `=COUNTIF(C$1:C$100,C${r})`;
  }
  Object.assign(loop, { F1: "=SUMIF(C$1:C$100,2,G$1)", G2: 5, G50: "=F1+1" });
  assert.equal(same([{ name: "S", cells: loop }]).S.G50, "#CIRCULAR!");
});

test("随机生成的工作簿，与逐格扫描逐位相同", () => {
  let seed = 20261228;
  const rnd = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  const pick = (list) => list[rnd(list.length)];
  const reads = { index: 0, scan: 0 };
  for (let round = 0; round < Number(process.env.CRITERIA_ROUNDS ?? 60); round++) {
    const rows = 30 + rnd(60);
    const pool = Array.from({ length: 2 + rnd(12) }, () => rnd(4) ? pick(VALUES) : rnd(1000) / 7);
    const sheets = ["甲", "乙"].map((name) => ({ name, cells: {}, styles: {} }));
    const ranges = Array.from({ length: 3 }, () => {
      const c0 = rnd(4), r0 = 1 + rnd(4), columns = "ABCDEF";
      const area = `$${columns[c0]}$${r0}:$${columns[c0 + rnd(3)]}$${rows + rnd(9)}`;
      return pick(["甲!", "乙!"]) + pick([area, area, area, `${columns[c0]}:${columns[c0]}`, `${columns[c0]}${r0}`]);
    });
    for (const { cells, styles } of sheets) {
      for (let r = 1; r <= rows; r++) {
        for (const c of "ABCDEF") {
          const kind = rnd(40);
          let v = kind < 26 ? pick(pool) : kind < 32 ? rnd(100) / 9 : undefined;
          if (kind === 33) v = `=${pick("ABCDEF".split(""))}${1 + rnd(rows)}`;
          if (kind === 34) v = `=${pick(["甲", "乙"])}!${pick("ABCDEFGH".split(""))}${1 + rnd(rows)}&""`;
          if (kind === 35 && !rnd(8)) v = pick([`=SEQUENCE(${1 + rnd(5)},${1 + rnd(2)})`, "=1/0", "=ROW()/3", `=INDIRECT("甲!G${1 + rnd(rows)}")`]);
          if (v === undefined) continue;
          cells[c + r] = v;
          if (typeof v === "string" && v.startsWith("=") && kind < 26) styles[c + r] = TEXT_STYLE;
        }
        for (const c of "GHI") {
          const crit = pick([`A${r}`, `$${pick("BCD".split(""))}${r}`, `乙!C${r}`, String(rnd(9)), '"abc"', `"="&A${r}`, `">"&B${r}`, '"a*"', '""']);
          const fn = pick(["COUNTIF", "SUMIF", "AVERAGEIF"]);
          const target = fn === "COUNTIF" || !rnd(4) ? "" : "," + pick(ranges);
          cells[c + r] = `=${fn}(${pick(ranges)},${crit}${target})`;
        }
      }
    }
    const run = (evaluate, kind) => {
      const counts = sheets.map((s) => counted(s.cells, "[A-F]"));
      const out = evaluate(sheets.map((s, i) => ({ ...s, cells: counts[i].cells })), opts);
      for (const c of counts) reads[kind] += c.reads;
      return out;
    };
    assert.deepStrictEqual(run(evaluateWorkbook, "index"), run(scan, "scan"), `第 ${round} 份`);
  }
  // 确认随机表确实走到了索引，而不是两边都在扫描。
  assert.ok(reads.index < reads.scan * 0.7, JSON.stringify(reads));
});

test("每行一条条件统计时，读取次数随行数线性增长", () => {
  const n = 2000;
  for (const [name, max] of [["COUNTIF", 6], ["SUMIF", 6], ["AVERAGEIF", 6]]) {
    const cells = {};
    for (let r = 1; r <= n; r++) {
      cells["A" + r] = "编号" + ((r * 7) % 1500);
      cells["B" + r] = r / 3;
      cells["D" + r] = `=${name}($A$1:$A$${n},A${r}${name === "COUNTIF" ? "" : `,$B$1:$B$${n}`})`;
    }
    const keys = counted(cells, "[AB]");
    evaluateWorkbook([{ name: "S", cells: keys.cells }], opts);
    assert.ok(keys.reads < max * 2 * n, name + " 读取次数 " + keys.reads);
  }
});

test("只用一次的区域和超出内存上限的区域照常扫描，结果不变", () => {
  const cells = {};
  // 逐行变长的区域各用一次，不建索引。
  for (let r = 1; r <= 200; r++) {
    cells["A" + r] = r % 13;
    cells["B" + r] = `=COUNTIF(A$1:A${r},A${r})`;
  }
  assert.equal(same([{ name: "S", cells }]).S.B200, 16);
  // 每列一万行，共 24 个不同的区域，超过每轮 20 万格的上限。
  const wide = {}, sums = {};
  const columns = "ABCDEFGHIJKLMNOPQRSTUVWX".split("");
  for (const [i, c] of columns.entries()) {
    for (let r = 1; r <= 10000; r += 97) wide[c + r] = (r + i) % 5;
    for (let k = 1; k <= 4; k++) sums[c + k] = `=COUNTIF(数据!${c}$1:${c}$10000,${k})`;
  }
  same([{ name: "数据", cells: wide }, { name: "S", cells: sums }]);
  // 很长的文本超过字符上限。
  const long = {};
  for (let r = 1; r <= 70; r++) {
    long["A" + r] = LONG.repeat(14) + (r % 60);
    long["B" + r] = `=COUNTIF(A$1:A$70,A${r})`;
  }
  assert.equal(same([{ name: "S", cells: long }]).S.B1, 2);
});

test("修改后重算和条件格式读取的都是当前的值", () => {
  const cells = {};
  for (let r = 1; r <= 100; r++) {
    cells["A" + r] = r % 10;
    cells["B" + r] = `=COUNTIF(A$1:A$100,${r % 10})`;
  }
  const sheets = [{ name: "S", cells }];
  let rule;
  assert.equal(evaluateWorkbook(sheets, { onRules: (reader) => { rule = reader; } }).values.S.B1, 10);
  const twice = () => [1, 2, 3].map(() => rule("S", "=COUNTIF($A$1:$A$100,1)=10", 0, 0));
  assert.deepEqual(twice(), [true, true, true]);
  cells.A1 = "改";
  assert.deepEqual(twice(), [false, false, false]);
  assert.equal(evaluateWorkbook(sheets).values.S.B1, 9);
});
