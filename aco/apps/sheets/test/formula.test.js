import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ERRORS, isError, colToIndex, indexToCol, parseRef, refName, parseRange, formatRange, usedBounds,
  evaluateWorkbook, evaluateCells, shiftFormula, adjustFormula, renameSheetInFormula, formulaReferences,
  FUNCTION_INFO, FUNCTION_NAMES, FUNCTION_CATEGORIES, imageFromValue, netCalls,
} from "../src/shared/formula.js";
import { computePivot, pivotOutputRange } from "../src/shared/pivot.js";

const NOW = new Date(Date.UTC(2025, 0, 15, 9, 30)); // 2025-01-15 09:30 UTC
const OPTS = { now: NOW, utcOffsetMinutes: 0 };

/** Evaluate one formula in cell Z99 against the given cells. */
function calc(formula, cells = {}) {
  return evaluateCells({ ...cells, Z99: formula }, OPTS).Z99;
}
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

const DATA = {
  A1: 1, A2: 2, A3: 3, A4: 4, A5: "text", A6: true,
  B1: "apple", B2: "Banana", B3: "cherry", B4: "apple", B5: "", B6: "date",
  C1: 10, C2: 20, C3: 30, C4: 40, C5: 50, C6: 60,
};

// ---------------------------------------------------------------- addressing

test("addressing helpers", () => {
  assert.equal(colToIndex("A"), 0);
  assert.equal(colToIndex("AA"), 26);
  assert.equal(indexToCol(27), "AB");
  assert.deepEqual(parseRef("$B$3"), { col: 1, row: 2, absCol: true, absRow: true });
  assert.deepEqual(parseRef("c4"), { col: 2, row: 3, absCol: false, absRow: false });
  assert.deepEqual(parseRef("A$1"), { col: 0, row: 0, absCol: false, absRow: true });
  assert.throws(() => parseRef("A0"));
  assert.equal(refName(2, 9), "C10");
  assert.deepEqual(parseRange("D9:B2"), { c0: 1, r0: 1, c1: 3, r1: 8 });
  assert.deepEqual(parseRange("B2"), { c0: 1, r0: 1, c1: 1, r1: 1 });
  assert.throws(() => parseRange("A1:B2:C3"));
  assert.throws(() => parseRange("A1:B2:"));
  assert.equal(formatRange({ c0: 0, r0: 0, c1: 1, r1: 2 }), "A1:B3");
  assert.equal(formatRange({ c0: 0, r0: 0, c1: 0, r1: 0 }), "A1");
  assert.deepEqual(usedBounds({}), { c1: -1, r1: -1 });
  assert.deepEqual(usedBounds({ B3: 1, A7: 2 }), { c1: 1, r1: 6 });
  assert.ok(isError("#N/A") && !isError("N/A") && ERRORS.includes("#CIRCULAR!"));
});

// ---------------------------------------------------------------- syntax & operators

test("literals, operators and precedence", () => {
  assert.equal(calc("=1+2*3"), 7);
  assert.equal(calc("=(1+2)*3"), 9);
  assert.equal(calc("=-2^2"), 4);
  assert.equal(calc("=2^3^2"), 64);
  assert.equal(calc("=.5+1e3"), 1000.5);
  assert.equal(calc("=50%"), 0.5);
  assert.equal(calc("=10%*200"), 20);
  assert.equal(calc('="a""b"'), 'a"b');
  assert.equal(calc('="x"&1&TRUE'), "x1TRUE");
  assert.equal(calc('="a"&1/3'), "a0.333333333333333");
  assert.equal(calc("=1+2=3"), true);
  assert.equal(calc('="ABC"="abc"'), true);
  assert.equal(calc('="a"<"B"'), true);
  assert.equal(calc('=1<"a"'), true);
  assert.equal(calc("=TRUE>1"), true);
  assert.equal(calc("=1<>2"), true);
  assert.equal(calc("=3>=3"), true);
  assert.equal(calc("=0.1+0.2=0.3"), true);
  assert.equal(calc("=+5"), 5);
  assert.equal(calc("=--TRUE"), 1);
  assert.equal(calc("=TRUE+TRUE"), 2);
  assert.equal(calc("= 1 + 2 "), 3);
});

test("coercion: empty cells, numeric text, errors", () => {
  assert.equal(calc("=Q1+1"), 1);
  assert.equal(calc('=Q1&"x"'), "x");
  assert.equal(calc("=Q1"), 0);
  assert.equal(calc('="3"+4'), 7);
  assert.equal(calc('="abc"+1'), "#VALUE!");
  assert.equal(calc("=A1+1", { A1: "12" }), 13);
  assert.equal(calc('="2025/1/1"+0'), 45658);
  assert.equal(calc("=1/0"), "#DIV/0!");
  assert.equal(calc("=NA()+1"), "#N/A");
  assert.equal(calc("=SQRT(-1)"), "#NUM!");
  assert.equal(calc("=FOO(1)"), "#NAME?");
  assert.equal(calc("=foo"), "#NAME?");
  assert.equal(calc("=1+"), "#NAME?");
  assert.equal(calc("=#REF!"), "#REF!");
  assert.equal(calc("=Nope!A1"), "#REF!");
});

test("user text that looks like an error is text, not an error", () => {
  const r = evaluateCells({ A1: "#N/A", A2: "=ISERROR(A1)", A3: "=ISTEXT(A1)", A4: '=A1&"!"' });
  assert.equal(r.A1, "#N/A");
  assert.equal(r.A2, false);
  assert.equal(r.A3, true);
  assert.equal(r.A4, "#N/A!");
});

test("function names are case-insensitive and may contain dots/digits", () => {
  assert.equal(calc("=sum(1,2)"), 3);
  assert.equal(calc("=Log10(1000)"), 3);
  near(calc("=stdev.s(2,4,4,4,5,5,7,9)"), 2.138089935);
});

test("ranges: whole columns and rows bounded by used range", () => {
  assert.equal(calc("=SUM(C:C)", DATA), 210);
  assert.equal(calc("=SUM(A:A)", DATA), 10);
  assert.equal(calc("=SUM(1:1)", DATA), 11);
  assert.equal(calc("=SUM($A$1:A3)", DATA), 6);
  assert.equal(calc("=COUNTA(B:B)", DATA), 5); // "" counts as empty
  assert.equal(calc("=SUM(A1:B2 )", { A1: 1, B2: 2 }), 3);
  assert.equal(calc("=SUM(A1:INDEX(A1:A4,3))", DATA), 6);
});

test("array literals", () => {
  assert.equal(calc("=SUM({1,2;3,4})"), 10);
  const r = evaluateWorkbook([{ name: "S", cells: { A1: "={1,2;3,4}" } }]);
  assert.equal(r.values.S.A1, 1);
  assert.deepEqual(r.spills.S, { B1: 2, A2: 3, B2: 4 });
  assert.equal(calc("=INDEX({10,20,30},2)"), 20);
});

// ---------------------------------------------------------------- cross-sheet

test("cross-sheet references incl. quoted Chinese names", () => {
  const r = evaluateWorkbook([
    { name: "Sheet1", cells: { A1: "=Sheet2!A1*2", A2: "='销售 数据'!B2+1", A3: "=SUM('销售 数据'!A1:B2)", A4: "=sheet2!A1", A5: "=销售2!A1" } },
    { name: "Sheet2", cells: { A1: 21 } },
    { name: "销售 数据", cells: { A1: 1, B1: 2, A2: 3, B2: 4 } },
    { name: "销售2", cells: { A1: "=Sheet1!A1+1" } },
  ]);
  assert.equal(r.values.Sheet1.A1, 42);
  assert.equal(r.values.Sheet1.A2, 5);
  assert.equal(r.values.Sheet1.A3, 10);
  assert.equal(r.values.Sheet1.A4, 21);
  assert.equal(r.values.Sheet1.A5, 43);
  assert.equal(r.values["销售2"].A1, 43);
});

// ---------------------------------------------------------------- cycles & perf

test("cycles become #CIRCULAR!", () => {
  const r = evaluateCells({ A1: "=B1", B1: "=A1", C1: "=C1+1", D1: "=A1+1", E1: 5 });
  assert.equal(r.A1, "#CIRCULAR!");
  assert.equal(r.B1, "#CIRCULAR!");
  assert.equal(r.C1, "#CIRCULAR!");
  assert.equal(r.D1, "#CIRCULAR!");
  assert.equal(r.E1, 5);
  const long = { A1: "=A3000" };
  for (let i = 2; i <= 3000; i++) long[`A${i}`] = `=A${i - 1}+1`;
  assert.equal(evaluateCells(long).A1500, "#CIRCULAR!");
});

test("perf: 20k-cell dependency chain (both directions) under 1s, no stack overflow", () => {
  const fwd = { A1: 1 };
  for (let i = 2; i <= 20000; i++) fwd[`A${i}`] = `=A${i - 1}+1`;
  let t = performance.now();
  assert.equal(evaluateCells(fwd).A20000, 20000);
  assert.ok(performance.now() - t < 1000, `forward took ${performance.now() - t}ms`);

  const rev = { A20000: 1 };
  for (let i = 19999; i >= 1; i--) rev[`A${i}`] = `=A${i + 1}+1`;
  t = performance.now();
  assert.equal(evaluateCells(rev).A1, 20000);
  assert.ok(performance.now() - t < 1000, `reverse took ${performance.now() - t}ms`);

  const indirect = { A1: 1 };
  for (let i = 2; i <= 2000; i++) indirect[`A${i}`] = `=INDIRECT("A${i - 1}")+1`;
  assert.equal(evaluateCells(indirect).A2000, 2000);
});

// ---------------------------------------------------------------- spills

test("dynamic arrays spill and can be referenced", () => {
  const r = evaluateWorkbook([
    { name: "S", cells: { A1: "=SEQUENCE(3)", B1: "=A2*10", C1: "=SUM(A1:A3)", D1: "=A1:A3*2", E5: "=SEQUENCE(2,2)", F6: "x", G1: "=ROWS(A:A)" } },
  ]);
  assert.equal(r.values.S.A1, 1);
  assert.deepEqual(r.spills.S.A2, 2);
  assert.equal(r.values.S.B1, 20);
  assert.equal(r.values.S.C1, 6);
  assert.equal(r.spills.S.D3, 6);
  assert.equal(r.values.S.E5, "#SPILL!");
  assert.equal(r.spills.S.F5, undefined);
});

test("只为真实公式错误报告原因，数组定位到首个阻挡格且不覆盖图片、附件、合并位置", () => {
  const s = {
    id: "book", name: "S", merges: ["C4:D4", "E9:F9"], styles: { F4: { img: "local" }, G4: { files: [{}] } },
    cells: {
      A1: "=SEQUENCE(4,2)", B3: "保留", A4: 0, C3: "=SEQUENCE(2)", F2: "=SEQUENCE(6)", G3: "=SEQUENCE(3)",
      J1: "=SEQUENCE(3)", I2: "=SEQUENCE(1,2)", A100000: "=SEQUENCE(2)", E9: "=SEQUENCE(3)",
      K1: "#N/A", K2: '="#REF!"', K3: "=IFERROR(1/0,1)", K4: "=1/0", K5: "=SUM(", K6: "=UNLISTED(1)",
      K7: "=IF()", K8: "=A1",
    },
  };
  const issues = {};
  const { values, spills } = evaluateWorkbook([s], {
    onFormulaError(id, ref, issue) { assert.equal(id, s.id); issues[ref] = issue; },
  });
  assert.deepEqual(issues.A1, { code: "#SPILL!", kind: "value", at: "B3" });
  assert.deepEqual(issues.I2, { code: "#SPILL!", kind: "array", at: "J2" });
  assert.deepEqual(issues.C3, { code: "#SPILL!", kind: "merge", at: "C4" });
  assert.equal(issues.E9.at, "E9");
  assert.equal(issues.F2.at, "F4");
  assert.equal(issues.G3.at, "G4");
  assert.equal(issues.G3.kind, "media");
  assert.equal(issues.A100000.kind, "bounds");
  assert.deepEqual(spills.S, { J2: 2, J3: 3 });
  assert.equal(values.S.B3, "保留");
  for (const ref of ["K1", "K2", "K3"]) assert.equal(issues[ref], undefined);
  assert.deepEqual(issues.K4, { code: "#DIV/0!" });
  assert.equal(issues.K5.kind, "syntax");
  assert.equal(issues.K6.name, "UNLISTED");
  assert.equal(issues.K7.kind, "arguments");
  assert.deepEqual(issues.K8, { code: "#SPILL!" });
});

test("spill blocked by data or by another spill", () => {
  const r = evaluateWorkbook([{ name: "S", cells: { A1: "=SEQUENCE(1,3)", B1: "", A2: "=SEQUENCE(1,2)", C2: "=TRANSPOSE(SEQUENCE(2))" } }]);
  assert.equal(r.values.S.A1, 1);
  assert.equal(r.spills.S.C1, 3);
  assert.equal(r.spills.S.B2, 2);
  assert.equal(r.values.S.C2, 1);
  assert.equal(r.spills.S.D2, 2);
  const r2 = evaluateWorkbook([{ name: "S", cells: { B1: "=SEQUENCE(2,2)", A2: "=SEQUENCE(1,3)", E1: "=SEQUENCE(3)", E3: 7 } }]);
  assert.equal(r2.values.S.B1, 1);
  assert.equal(r2.spills.S.C2, 4);
  assert.equal(r2.values.S.A2, "#SPILL!");
  assert.equal(r2.values.S.E1, "#SPILL!");
  assert.equal(r2.spills.S.E2, undefined);
});

test("spill references track anchors across sheets, including one-cell arrays and Excel XML names", () => {
  const s = { name: "Sales Q1", cells: { A1: 3, C1: "=SEQUENCE(A1,2)", F1: "=SEQUENCE(1)", H1: "=SUM(C1#)" } };
  const t = { name: "合计", cells: {
    A1: "=ROWS('Sales Q1'!$C$1#)", A2: "=COLUMNS('Sales Q1'!C1#)", B1: "='Sales Q1'!C1#",
    E1: "=SUM(_xlfn.ANCHORARRAY('Sales Q1'!C1))", E2: "=SUM('Sales Q1'!F1#)", E3: "=SUM('Sales Q1'!A1#)",
    E4: "=SUM('Sales Q1'!C2#)", E5: "=SUM(E5#)", G1: "=_xlfn._xlws.FILTER(B1:C3,B1:B3>1)",
    I2: "=_xlfn.SINGLE(B1:B3)", J2: '="A1#"', K2: "=ROWS(B1#)",
  } };
  const wb = evaluateWorkbook([s, t]);
  assert.equal(wb.values[s.name].H1, 21);
  assert.equal(wb.values.合计.A1, 3);
  assert.equal(wb.values.合计.A2, 2);
  assert.equal(wb.spills.合计.C3, 6);
  assert.equal(wb.values.合计.E1, 21);
  assert.equal(wb.values.合计.E2, 1);
  assert.equal(wb.values.合计.E3, "#REF!");
  assert.equal(wb.values.合计.E4, "#REF!");
  assert.equal(wb.values.合计.E5, "#CIRCULAR!");
  assert.equal(wb.spills.合计.H2, 6);
  assert.equal(wb.values.合计.I2, 3);
  assert.equal(wb.values.合计.J2, "A1#");
  assert.equal(wb.values.合计.K2, 3);
  assert.equal(shiftFormula('=SUM(A1#,$B$2#,"A1#")', 2, 1), '=SUM(B3#,$B$2#,"A1#")');
  assert.equal(renameSheetInFormula(t.cells.B1, s.name, "New"), "=New!C1#");
  s.cells.A1 = 5;
  assert.equal(evaluateWorkbook([s, t]).values.合计.K2, 5);
});

test("evaluateCells merges spills and 1x1 arrays return scalars", () => {
  const r = evaluateCells({ A1: "=SEQUENCE(2)", B1: "=SEQUENCE(1)", C1: "=A1:A1" });
  assert.equal(r.A2, 2);
  assert.equal(r.B1, 1);
  assert.equal(r.C1, 1);
});

// ---------------------------------------------------------------- math

test("math functions", () => {
  assert.equal(calc("=SUM(A1:A6,10)", DATA), 20);
  assert.equal(calc('=SUM(1,"2",TRUE)'), 4);
  assert.equal(calc('=SUM("x")'), "#VALUE!");
  assert.equal(calc("=SUMIF(A1:A4,\">2\")", DATA), 7);
  assert.equal(calc('=SUMIF(B1:B4,"apple",C1:C4)', DATA), 50);
  assert.equal(calc('=SUMIF(B1:B6,"*an*",C1)', DATA), 20);
  assert.equal(calc('=SUMIFS(C1:C6,B1:B6,"apple",A1:A6,">1")', DATA), 40);
  assert.equal(calc("=SUMPRODUCT(A1:A4,C1:C4)", DATA), 300);
  assert.equal(calc("=SUMPRODUCT((A1:A4>1)*(C1:C4))", DATA), 90);
  assert.equal(calc("=SUMPRODUCT(A1:A2,C1:C3)", DATA), "#VALUE!");
  assert.equal(calc("=PRODUCT(A1:A4)", DATA), 24);
  assert.equal(calc("=ROUND(2.345,2)"), 2.35);
  assert.equal(calc("=ROUND(1.005,2)"), 1.01);
  assert.equal(calc("=ROUND(-2.5,0)"), -3);
  assert.equal(calc("=ROUND(1234,-2)"), 1200);
  assert.equal(calc("=ROUNDUP(3.141,2)"), 3.15);
  assert.equal(calc("=ROUNDDOWN(-3.149,2)"), -3.14);
  assert.equal(calc("=INT(-3.5)"), -4);
  assert.equal(calc("=TRUNC(-3.59,1)"), -3.5);
  assert.equal(calc("=ABS(-4)"), 4);
  assert.equal(calc("=MOD(-3,2)"), 1);
  assert.equal(calc("=MOD(3,-2)"), -1);
  assert.equal(calc("=MOD(1,0)"), "#DIV/0!");
  assert.equal(calc("=POWER(2,10)"), 1024);
  assert.equal(calc("=SQRT(16)"), 4);
  near(calc("=EXP(1)"), Math.E);
  near(calc("=LN(EXP(2))"), 2);
  assert.equal(calc("=LOG(8,2)"), 3);
  assert.equal(calc("=LOG(100)"), 2);
  assert.equal(calc("=LOG10(0)"), "#NUM!");
  near(calc("=PI()"), Math.PI);
  const rnd = calc("=RAND()");
  assert.ok(rnd >= 0 && rnd < 1);
  const rb = calc("=RANDBETWEEN(5,7)");
  assert.ok([5, 6, 7].includes(rb));
  assert.equal(calc("=CEILING(4.42,0.05)"), 4.45);
  assert.equal(calc("=CEILING(4.4,0.05)"), 4.4);
  assert.equal(calc("=CEILING(-2.5,2)"), -2);
  assert.equal(calc("=CEILING(2.5,-2)"), "#NUM!");
  assert.equal(calc("=FLOOR(-2.5,2)"), -4);
  assert.equal(calc("=FLOOR(7,3)"), 6);
  assert.equal(calc("=SIGN(-7)"), -1);
  assert.equal(calc("=QUOTIENT(-7,2)"), -3);
  assert.equal(calc("=GCD(24,36,48)"), 12);
  assert.equal(calc("=LCM(4,6)"), 12);
  assert.equal(calc("=FACT(5)"), 120);
  assert.equal(calc("=FACT(-1)"), "#NUM!");
  assert.equal(calc("=EVEN(1.5)"), 2);
  assert.equal(calc("=EVEN(-1)"), -2);
  assert.equal(calc("=ODD(2)"), 3);
  assert.equal(calc("=ODD(-1.5)"), -3);
});

test("SUBTOTAL ignores nested subtotals", () => {
  const cells = { A1: 1, A2: 2, A3: "=SUBTOTAL(9,A1:A2)", A4: 4, A5: "=SUBTOTAL(9,A1:A4)", A6: "=SUBTOTAL(101,A1:A4)", A7: "=SUBTOTAL(3,A1:A4)", A8: "=SUBTOTAL(4,A1:A4)", A9: "=SUBTOTAL(12,A1)" };
  const r = evaluateCells(cells);
  assert.equal(r.A3, 3);
  assert.equal(r.A5, 7);
  near(r.A6, 7 / 3);
  assert.equal(r.A7, 3);
  assert.equal(r.A8, 4);
  assert.equal(r.A9, "#VALUE!");
});

test("SUBTOTAL and AGGREGATE use filtered rows on the referenced sheet and handle manual hiding independently", () => {
  const data = {
    name: "账单", rows: 8, hiddenRows: [3], groups: { rows: [{ start: 4, end: 4, collapsed: true }] },
    cells: { A1: "部门", B1: "金额", A2: "甲", A3: "乙", A4: "甲", A5: "甲", B2: 30, B3: 80, B4: 40, B5: 2, B6: 1 },
    filter: { range: "A1:B5", criteria: { 0: { values: ["乙"] } } },
  };
  const stats = { name: "统计", cells: {
    C1: "=SUBTOTAL(9,账单!B2:B6)", C2: "=SUBTOTAL(109,账单!B2:B6)", C3: "=SUM(账单!B2:B6)",
    C4: "=AGGREGATE(9,1,账单!B2:B6)", C5: "=AGGREGATE(9,4,账单!B2:B6)", C6: "=C1-C2",
  } };
  assert.deepEqual(evaluateWorkbook([stats, data]).values.统计, { C1: 73, C2: 31, C3: 153, C4: 31, C5: 73, C6: 42 });
});

test("SUBTOTAL respects formatted formula results and color filters, and ignores errors in excluded rows", () => {
  const sheet = {
    name: "项目", rows: 6,
    cells: { A1: "进度", A2: "=1/2", A3: "=1/4", A4: "=3/4", B2: "=1/0", B3: 30, B4: 12, C1: "=SUBTOTAL(9,B:B)" },
    styles: { A2: { nf: "0%" }, A3: { nf: "0%" }, A4: { nf: "0%" }, B3: { bg: "#abcdef" }, B2: { bg: "#abcdef" } },
    filter: { range: "A1:B4", criteria: { 0: { values: ["50%"] }, 1: { color: { kind: "bg", value: "#ABCDEF" } } } },
  };
  assert.equal(evaluateWorkbook([sheet]).values.项目.C1, 30);
  delete sheet.filter.criteria[1];
  assert.equal(evaluateWorkbook([sheet]).values.项目.C1, 42);
});

// ---------------------------------------------------------------- statistics

test("statistics functions", () => {
  assert.equal(calc("=AVERAGE(A1:A6)", DATA), 2.5);
  assert.equal(calc("=AVERAGE(Q1:Q3)"), "#DIV/0!");
  near(calc("=AVERAGEA(A1:A6)", DATA), 11 / 6);
  assert.equal(calc('=AVERAGEIF(B1:B4,"apple",C1:C4)', DATA), 25);
  assert.equal(calc('=AVERAGEIF(B1:B4,"zzz",C1:C4)', DATA), "#DIV/0!");
  assert.equal(calc('=AVERAGEIFS(C1:C6,A1:A6,">=2",A1:A6,"<=3")', DATA), 25);
  assert.equal(calc("=COUNT(A1:A6)", DATA), 4);
  assert.equal(calc('=COUNT(1,"2","x",TRUE)'), 3);
  assert.equal(calc("=COUNTA(A1:B6)", DATA), 11);
  assert.equal(calc("=COUNTBLANK(B1:B8)", DATA), 3);
  assert.equal(calc('=COUNTIF(B1:B6,"apple")', DATA), 2);
  assert.equal(calc('=COUNTIF(B1:B6,"APPLE")', DATA), 2);
  assert.equal(calc('=COUNTIF(B1:B6,"<>apple")', DATA), 4);
  assert.equal(calc('=COUNTIF(B1:B6,"?????")', DATA), 2);
  assert.equal(calc('=COUNTIF(C1:C6,">=30")', DATA), 4);
  assert.equal(calc("=COUNTIF(C1:C6,20)", DATA), 1);
  assert.equal(calc('=COUNTIF(B1:B6,"")', DATA), 1);
  assert.equal(calc('=COUNTIF(B1:B8,"=")', DATA), 3);
  assert.equal(calc('=COUNTIF(B1:B6,"<>")', DATA), 5);
  assert.equal(calc('=COUNTIF(D1:D3,"a~*b")', { D1: "a*b", D2: "axb", D3: "a*b" }), 2);
  assert.equal(calc('=COUNTIF(A1:A6,TRUE)', DATA), 1);
  assert.equal(calc('=COUNTIFS(B1:B6,"apple",C1:C6,">10")', DATA), 1);
  assert.equal(calc('=COUNTIFS(B1:B6,"apple",C1:C5,">10")', DATA), "#VALUE!");
  assert.equal(calc("=MAX(A1:A6,-1)", DATA), 4);
  assert.equal(calc("=MAX(Q1:Q2)"), 0);
  assert.equal(calc("=MIN(C1:C6)", DATA), 10);
  assert.equal(calc('=MAXIFS(C1:C6,B1:B6,"apple")', DATA), 40);
  assert.equal(calc('=MINIFS(C1:C6,B1:B6,"apple")', DATA), 10);
  assert.equal(calc("=MEDIAN(1,3,2,4)"), 2.5);
  assert.equal(calc("=MODE(1,2,2,3,3)"), 2);
  assert.equal(calc("=MODE(1,2,3)"), "#N/A");
  assert.equal(calc("=LARGE(C1:C6,2)", DATA), 50);
  assert.equal(calc("=SMALL(C1:C6,7)", DATA), "#NUM!");
  assert.equal(calc("=RANK(40,C1:C6)", DATA), 3);
  assert.equal(calc("=RANK(40,C1:C6,1)", DATA), 4);
  assert.equal(calc("=RANK(41,C1:C6)", DATA), "#N/A");
  near(calc("=STDEV(2,4,4,4,5,5,7,9)"), 2.138089935);
  near(calc("=STDEV.P(2,4,4,4,5,5,7,9)"), 2);
  near(calc("=VAR(1,2,3,4)"), 1.6666666667);
  near(calc("=VAR.S(1,2,3,4)"), 1.6666666667);
  near(calc("=VAR.P(1,2,3,4)"), 1.25);
  assert.equal(calc("=STDEV(1)"), "#DIV/0!");
  assert.equal(calc("=PERCENTILE(C1:C6,0.5)", DATA), 35);
  assert.equal(calc("=PERCENTILE({1,2,3,4},0.25)"), 1.75);
  assert.equal(calc("=QUARTILE({1,2,3,4},3)"), 3.25);
  assert.equal(calc("=QUARTILE({1,2,3,4},5)"), "#NUM!");
});

// ---------------------------------------------------------------- logic

test("logic functions", () => {
  assert.equal(calc('=IF(1>2,"y","n")'), "n");
  assert.equal(calc("=IF(FALSE,1)"), false);
  assert.equal(calc("=IF(TRUE,,1)"), 0);
  assert.equal(calc('=IF(TRUE,1,1/0)'), 1);
  assert.equal(calc('=IF("x",1,2)'), "#VALUE!");
  assert.equal(calc('=IFS(1>2,"a",2>1,"b")'), "b");
  assert.equal(calc("=IFS(FALSE,1)"), "#N/A");
  assert.equal(calc('=IFERROR(1/0,"bad")'), "bad");
  assert.equal(calc("=IFERROR(5,0)"), 5);
  assert.equal(calc('=IFNA(NA(),"na")'), "na");
  assert.equal(calc('=IFNA(1/0,"na")'), "#DIV/0!");
  assert.equal(calc("=AND(TRUE,1,A1:A2)", DATA), true);
  assert.equal(calc("=AND(TRUE,0)"), false);
  assert.equal(calc("=OR(FALSE,0,A1)", DATA), true);
  assert.equal(calc("=AND(B1:B2)", DATA), "#VALUE!");
  assert.equal(calc("=NOT(1)"), false);
  assert.equal(calc("=XOR(TRUE,TRUE,TRUE)"), true);
  assert.equal(calc("=XOR(TRUE,TRUE)"), false);
  assert.equal(calc('=SWITCH(2,1,"one",2,"two","other")'), "two");
  assert.equal(calc('=SWITCH(9,1,"one","other")'), "other");
  assert.equal(calc('=SWITCH(9,1,"one")'), "#N/A");
  assert.equal(calc("=TRUE()"), true);
  assert.equal(calc("=FALSE()"), false);
});

// ---------------------------------------------------------------- text

test("text functions", () => {
  assert.equal(calc('=CONCATENATE("a",1,TRUE)'), "a1TRUE");
  assert.equal(calc("=CONCAT(A1:A3,\"x\")", DATA), "123x");
  assert.equal(calc('=TEXTJOIN("-",TRUE,B1:B6)', DATA), "apple-Banana-cherry-apple-date");
  assert.equal(calc('=TEXTJOIN(",",FALSE,"a","","b")'), "a,,b");
  assert.equal(calc('=LEFT("飞书表格",2)'), "飞书");
  assert.equal(calc('=LEFT("abc")'), "a");
  assert.equal(calc('=RIGHT("abcdef",3)'), "def");
  assert.equal(calc('=MID("abcdef",2,3)'), "bcd");
  assert.equal(calc('=MID("abc",0,1)'), "#VALUE!");
  assert.equal(calc('=LEN("飞书 ok")'), 5);
  assert.equal(calc('=LOWER("AbC")'), "abc");
  assert.equal(calc('=UPPER("AbC")'), "ABC");
  assert.equal(calc('=PROPER("hello wORLD-foo")'), "Hello World-Foo");
  assert.equal(calc('=TRIM("  a   b  ")'), "a b");
  assert.equal(calc('=SUBSTITUTE("a-b-c","-","+")'), "a+b+c");
  assert.equal(calc('=SUBSTITUTE("a-b-c","-","+",2)'), "a-b+c");
  assert.equal(calc('=REPLACE("abcdef",2,3,"XY")'), "aXYef");
  assert.equal(calc('=FIND("b","abcb")'), 2);
  assert.equal(calc('=FIND("B","abc")'), "#VALUE!");
  assert.equal(calc('=FIND("b","abcb",3)'), 4);
  assert.equal(calc('=SEARCH("B","abc")'), 2);
  assert.equal(calc('=SEARCH("c?e","abcdef")'), 3);
  assert.equal(calc('=REPT("ab",3)'), "ababab");
  assert.equal(calc('=TEXT(1234.5,"#,##0.00")'), "1,234.50");
  assert.equal(calc('=TEXT(0.256,"0.0%")'), "25.6%");
  assert.equal(calc('=TEXT(45658,"yyyy-mm-dd")'), "2025-01-01");
  assert.equal(calc('=TEXT("12","000")'), "012");
  assert.equal(calc('=VALUE("1,234.5")'), 1234.5);
  assert.equal(calc('=VALUE("12%")'), 0.12);
  assert.equal(calc('=VALUE("abc")'), "#VALUE!");
  assert.equal(calc('=EXACT("a","A")'), false);
  assert.equal(calc("=CHAR(65)"), "A");
  assert.equal(calc('=CODE("A")'), 65);
  assert.equal(calc('=CODE("")'), "#VALUE!");
  assert.equal(calc('=REGEXMATCH("abc123","\\d+")'), true);
  assert.equal(calc('=REGEXMATCH("abc","^\\d")'), false);
  assert.equal(calc('=REGEXEXTRACT("订单号: 8812","\\d+")'), "8812");
  assert.equal(calc('=REGEXEXTRACT("abc","(b)(c)")'), "b");
  assert.equal(calc('=REGEXEXTRACT("abc","\\d")'), "#N/A");
  assert.equal(calc('=REGEXREPLACE("a1b2","\\d","#")'), "a#b#");
  assert.equal(calc('=REGEXREPLACE("john smith","(\\w+) (\\w+)","$2 $1")'), "smith john");
  assert.equal(calc('=REGEXMATCH("a","(")'), "#VALUE!");
});

test("SPLIT spills horizontally and converts numbers", () => {
  const r = evaluateCells({ A1: '=SPLIT("a,b;;3",",;")' });
  assert.equal(r.A1, "a");
  assert.equal(r.B1, "b");
  assert.equal(r.C1, 3);
  const r2 = evaluateCells({ A1: '=SPLIT("a--b","--",FALSE)' });
  assert.deepEqual([r2.A1, r2.B1], ["a", "b"]);
  const r3 = evaluateCells({ A1: '=SPLIT("a,,b",",",TRUE,FALSE)' });
  assert.deepEqual([r3.A1, r3.B1, r3.C1], ["a", "", "b"]);
});

// ---------------------------------------------------------------- dates

test("date functions", () => {
  assert.equal(calc("=DATE(2025,1,1)"), 45658);
  assert.equal(calc("=DATE(2024,14,1)"), calc("=DATE(2025,2,1)"));
  assert.equal(calc("=DATE(2025,3,0)"), calc("=DATE(2025,2,28)"));
  assert.equal(calc("=DATE(99,1,1)"), calc("=DATE(1999,1,1)"));
  assert.equal(calc("=DATE(1900,3,1)"), 61);
  assert.equal(calc("=DATE(1900,1,1)"), 1);
  assert.equal(calc("=TIME(12,0,0)"), 0.5);
  assert.equal(calc("=TIME(25,0,0)"), 1 / 24);
  assert.equal(calc("=TODAY()"), 45672);
  near(calc("=NOW()"), 45672 + 9.5 / 24);
  assert.equal(evaluateCells({ A1: "=TODAY()" }, { now: NOW, utcOffsetMinutes: 8 * 60 }).A1, 45672);
  assert.equal(calc("=YEAR(45658)"), 2025);
  assert.equal(calc("=MONTH(45700)"), 2);
  assert.equal(calc("=DAY(45700)"), 12);
  assert.equal(calc('=YEAR("2026/11/28")'), 2026);
  assert.equal(calc("=HOUR(0.75)"), 18);
  assert.equal(calc("=MINUTE(TIME(10,45,30))"), 45);
  assert.equal(calc("=SECOND(TIME(10,45,30))"), 30);
  assert.equal(calc("=WEEKDAY(45658)"), 4); // Wednesday
  assert.equal(calc("=WEEKDAY(45658,2)"), 3);
  assert.equal(calc("=WEEKDAY(45658,3)"), 2);
  assert.equal(calc("=WEEKNUM(DATE(2025,1,1))"), 1);
  assert.equal(calc("=WEEKNUM(DATE(2025,1,5))"), 2);
  assert.equal(calc("=WEEKNUM(DATE(2025,1,5),2)"), 1);
  assert.equal(calc("=WEEKNUM(DATE(2021,1,1),21)"), 53);
  assert.equal(calc('=DATEDIF(DATE(2020,5,15),DATE(2025,1,10),"Y")'), 4);
  assert.equal(calc('=DATEDIF(DATE(2020,5,15),DATE(2025,1,10),"M")'), 55);
  assert.equal(calc('=DATEDIF(DATE(2025,1,1),DATE(2025,3,1),"D")'), 59);
  assert.equal(calc('=DATEDIF(DATE(2020,5,15),DATE(2025,1,10),"YM")'), 7);
  assert.equal(calc('=DATEDIF(DATE(2020,5,15),DATE(2025,1,10),"MD")'), 26);
  assert.equal(calc('=DATEDIF(DATE(2020,5,15),DATE(2025,1,10),"YD")'), 240);
  assert.equal(calc('=DATEDIF(DATE(2025,1,2),DATE(2025,1,1),"D")'), "#NUM!");
  assert.equal(calc("=DAYS(DATE(2025,3,1),DATE(2025,1,1))"), 59);
  assert.equal(calc("=EDATE(DATE(2025,1,31),1)"), calc("=DATE(2025,2,28)"));
  assert.equal(calc("=EDATE(DATE(2025,3,15),-3)"), calc("=DATE(2024,12,15)"));
  assert.equal(calc("=EOMONTH(DATE(2024,1,15),1)"), calc("=DATE(2024,2,29)"));
  assert.equal(calc("=EOMONTH(DATE(2025,1,15),0)"), calc("=DATE(2025,1,31)"));
  assert.equal(calc("=NETWORKDAYS(DATE(2025,1,1),DATE(2025,1,31))"), 23);
  assert.equal(calc("=NETWORKDAYS(DATE(2025,1,1),DATE(2025,1,31),A1)", { A1: 45658 }), 22);
  assert.equal(calc("=NETWORKDAYS(DATE(2025,1,31),DATE(2025,1,1))"), -23);
  assert.equal(calc("=WORKDAY(DATE(2025,1,3),1)"), calc("=DATE(2025,1,6)"));
  assert.equal(calc("=WORKDAY(DATE(2025,1,6),-1)"), calc("=DATE(2025,1,3)"));
  assert.equal(calc("=WORKDAY(DATE(2025,1,3),1,{45663})"), calc("=DATE(2025,1,7)"));
  assert.equal(calc('=DATEVALUE("2025/1/1")'), 45658);
  assert.equal(calc('=DATEVALUE("2025年1月1日")'), 45658);
  assert.equal(calc('=DATEVALUE("hello")'), "#VALUE!");
  assert.equal(calc('=TIMEVALUE("18:00")'), 0.75);
  assert.equal(calc("=DATE(2025,1,1)+1"), 45659);
});

// ---------------------------------------------------------------- lookup

const TABLE = {
  A1: "id", B1: "name", C1: "score",
  A2: 1, B2: "张三", C2: 88,
  A3: 2, B3: "李四", C3: 92,
  A4: 3, B4: "王五", C4: 75,
  E1: 0, E2: 60, E3: 80, E4: 90, F1: "F", F2: "D", F3: "B", F4: "A",
};

test("lookup functions", () => {
  assert.equal(calc("=VLOOKUP(2,A2:C4,2,FALSE)", TABLE), "李四");
  assert.equal(calc("=VLOOKUP(5,A2:C4,2,FALSE)", TABLE), "#N/A");
  assert.equal(calc("=VLOOKUP(85,E1:F4,2)", TABLE), "B");
  assert.equal(calc("=VLOOKUP(85,E1:F4,2,TRUE)", TABLE), "B");
  assert.equal(calc("=VLOOKUP(-1,E1:F4,2)", TABLE), "#N/A");
  assert.equal(calc('=VLOOKUP("李*",B2:C4,2,FALSE)', TABLE), 92);
  assert.equal(calc("=VLOOKUP(2,A2:C4,4,FALSE)", TABLE), "#REF!");
  assert.equal(calc('=HLOOKUP("score",A1:C4,3,FALSE)', TABLE), 92);
  assert.equal(calc("=LOOKUP(85,E1:E4,F1:F4)", TABLE), "B");
  assert.equal(calc("=LOOKUP(85,E1:F4)", TABLE), "B");
  assert.equal(calc("=INDEX(A1:C4,3,2)", TABLE), "李四");
  assert.equal(calc("=INDEX(A1:C4,5,1)", TABLE), "#REF!");
  assert.equal(calc("=SUM(INDEX(A2:C4,0,3))", TABLE), 255);
  assert.equal(calc("=SUM(INDEX(A2:C4,2,0))", TABLE), 94);
  assert.equal(calc('=MATCH("王五",B1:B4,0)', TABLE), 4);
  assert.equal(calc("=MATCH(85,E1:E4)", TABLE), 3);
  assert.equal(calc("=MATCH(85,E1:E4,1)", TABLE), 3);
  assert.equal(calc("=MATCH(7,{9,8,7,6},-1)"), 3);
  assert.equal(calc("=MATCH(7.5,{9,8,7,6},-1)"), 2);
  assert.equal(calc('=MATCH("x",B1:B4,0)', TABLE), "#N/A");
  assert.equal(calc('=INDEX(C1:C4,MATCH("王五",B1:B4,0))', TABLE), 75);
  assert.equal(calc('=XLOOKUP("李四",B2:B4,C2:C4)', TABLE), 92);
  assert.equal(calc('=XLOOKUP("赵六",B2:B4,C2:C4,"无")', TABLE), "无");
  assert.equal(calc('=XLOOKUP("赵六",B2:B4,C2:C4)', TABLE), "#N/A");
  assert.equal(calc("=XLOOKUP(85,E1:E4,F1:F4,,-1)", TABLE), "B");
  assert.equal(calc("=XLOOKUP(85,E1:E4,F1:F4,,1)", TABLE), "A");
  assert.equal(calc('=XLOOKUP("王*",B2:B4,C2:C4,,2)', TABLE), 75);
  assert.equal(calc("=XLOOKUP(1,{1,2,1},{10,20,30},,0,-1)"), 30);
  const r = evaluateCells({ ...TABLE, H1: "=XLOOKUP(2,A2:A4,A2:C4)" });
  assert.deepEqual([r.H1, r.I1, r.J1], [2, "李四", 92]);
  assert.equal(calc('=CHOOSE(2,"a","b","c")'), "b");
  assert.equal(calc('=CHOOSE(4,"a","b","c")'), "#VALUE!");
  assert.equal(calc("=SUM(CHOOSE(2,A2:A4,C2:C4))", TABLE), 255);
  assert.equal(calc("=ROW()"), 99);
  assert.equal(calc("=COLUMN()"), 26);
  assert.equal(calc("=ROW(C7)"), 7);
  assert.equal(calc("=COLUMN(AB1)"), 28);
  assert.equal(calc("=SUM(ROW(A1:A3))"), 6);
  assert.equal(calc("=ROWS(A1:C4)"), 4);
  assert.equal(calc("=COLUMNS(A1:C4)"), 3);
  assert.equal(calc("=ROWS({1;2;3})"), 3);
  assert.equal(calc("=SUM(OFFSET(A1,1,2,3,1))", TABLE), 255);
  assert.equal(calc("=OFFSET(A1,1,1)", TABLE), "张三");
  assert.equal(calc("=OFFSET(A1,-1,0)", TABLE), "#REF!");
  assert.equal(calc('=INDIRECT("B3")', TABLE), "李四");
  assert.equal(calc('=SUM(INDIRECT("C2:C4"))', TABLE), 255);
  assert.equal(calc('=INDIRECT("R3C2",FALSE)', TABLE), "李四");
  assert.equal(calc('=INDIRECT("bogus")'), "#REF!");
  assert.equal(calc("=ADDRESS(2,3)"), "$C$2");
  assert.equal(calc("=ADDRESS(2,3,4)"), "C2");
  assert.equal(calc("=ADDRESS(2,3,2)"), "C$2");
  assert.equal(calc("=ADDRESS(2,3,1,FALSE)"), "R2C3");
  assert.equal(calc('=ADDRESS(1,1,1,TRUE,"销售 数据")'), "'销售 数据'!$A$1");
  const wb = evaluateWorkbook([
    { name: "S1", cells: { A1: '=INDIRECT("\'数据 表\'!A1")*2' } },
    { name: "数据 表", cells: { A1: 21 } },
  ]);
  assert.equal(wb.values.S1.A1, 42);
});

// ---------------------------------------------------------------- info

test("info functions", () => {
  assert.equal(calc("=ISBLANK(Q1)"), true);
  assert.equal(calc("=ISBLANK(A1)", { A1: 0 }), false);
  assert.equal(calc('=ISBLANK(A1)', { A1: '=""' }), false);
  assert.equal(calc("=ISNUMBER(1)"), true);
  assert.equal(calc('=ISNUMBER("1")'), false);
  assert.equal(calc('=ISTEXT("a")'), true);
  assert.equal(calc("=ISERROR(1/0)"), true);
  assert.equal(calc("=ISERROR(1)"), false);
  assert.equal(calc("=ISNA(NA())"), true);
  assert.equal(calc("=ISNA(1/0)"), false);
  assert.equal(calc("=ISERR(NA())"), false);
  assert.equal(calc("=ISLOGICAL(TRUE)"), true);
  assert.equal(calc("=ISEVEN(4)"), true);
  assert.equal(calc("=ISEVEN(-3)"), false);
  assert.equal(calc("=ISODD(-3)"), true);
  assert.equal(calc('=ISODD("x")'), "#VALUE!");
  assert.equal(calc("=NA()"), "#N/A");
});

// ---------------------------------------------------------------- dynamic arrays

test("FILTER / SORT / UNIQUE / SEQUENCE / TRANSPOSE / ARRAYFORMULA", () => {
  const cells = {
    A1: "王五", B1: 75, A2: "张三", B2: 88, A3: "李四", B3: 92, A4: "张三", B4: 60,
    D1: '=FILTER(A1:B4,B1:B4>=80)',
    G1: "=SORT(B1:B4,1,-1)",
    H1: "=UNIQUE(A1:A4)",
    I1: "=SEQUENCE(2,3,10,5)",
    I4: "=TRANSPOSE(A1:B2)",
    L1: "=ARRAYFORMULA(B1:B4*2)",
    M1: '=FILTER(A1:A4,B1:B4>100,"无")',
    N1: "=FILTER(A1:A4,B1:B4>100)",
    O1: '=SORT(A1:B4,2,1)',
    Q1: "=UNIQUE(A1:A4,FALSE,TRUE)",
    R1: "=SUM(FILTER(B1:B4,A1:A4=\"张三\"))",
    S1: '=ARRAYFORMULA(IF(B1:B4>80,"优","良"))',
    T1: "=ARRAYFORMULA(LEN(A1:A4))",
    U1: "=SORT({3;1;2})",
  };
  const r = evaluateCells(cells);
  assert.deepEqual([r.D1, r.E1, r.D2, r.E2, r.D3], ["张三", 88, "李四", 92, undefined]);
  assert.deepEqual([r.G1, r.G2, r.G3, r.G4], [92, 88, 75, 60]);
  assert.deepEqual([r.H1, r.H2, r.H3, r.H4], ["王五", "张三", "李四", undefined]);
  assert.deepEqual([r.I1, r.J1, r.K1, r.I2, r.K2], [10, 15, 20, 25, 35]);
  assert.deepEqual([r.I4, r.J4, r.I5, r.J5], ["王五", "张三", 75, 88]);
  assert.deepEqual([r.L1, r.L4], [150, 120]);
  assert.equal(r.M1, "无");
  assert.equal(r.N1, "#N/A");
  assert.deepEqual([r.O1, r.P1, r.O4, r.P4], ["张三", 60, "李四", 92]);
  assert.deepEqual([r.Q1, r.Q2, r.Q3], ["王五", "李四", undefined]);
  assert.equal(r.R1, 148);
  assert.deepEqual([r.S1, r.S2, r.S3, r.S4], ["良", "优", "优", "良"]);
  assert.deepEqual([r.T1, r.T4], [2, 2]);
  assert.deepEqual([r.U1, r.U2, r.U3], [1, 2, 3]);
});

// ---------------------------------------------------------------- transforms

test("shiftFormula moves relative parts only", () => {
  assert.equal(shiftFormula("=A1+$B$2+C$3+$D4", 1, 1), "=B2+$B$2+D$3+$D5");
  assert.equal(shiftFormula("=SUM(A1:B2)", 2, 0), "=SUM(A3:B4)");
  assert.equal(shiftFormula("=SUM(A:A)", 5, 1), "=SUM(B:B)");
  assert.equal(shiftFormula("=SUM(1:1)", 1, 3), "=SUM(2:2)");
  assert.equal(shiftFormula("=Sheet2!A1 + 'my sheet'!B2", 1, 0), "=Sheet2!A2 + 'my sheet'!B3");
  assert.equal(shiftFormula('="A1"&A1', 1, 0), '="A1"&A2');
  assert.equal(shiftFormula("=A1+B1", -1, 0), "=#REF!+#REF!");
  assert.equal(shiftFormula("=$A$1", -5, -5), "=$A$1");
  assert.equal(shiftFormula("=LOG10(A1)", 1, 0), "=LOG10(A2)");
  assert.equal(shiftFormula("plain text", 1, 1), "plain text");
  assert.equal(evaluateCells({ A1: shiftFormula("=Z1", -1, 0) }).A1, "#REF!");
});

test("adjustFormula: insert rows/cols", () => {
  const o = { formulaSheet: "S", targetSheet: "S", axis: "row", index: 4, count: 2 };
  assert.equal(adjustFormula("=A4+A5+$A$6", o), "=A4+A7+$A$8");
  assert.equal(adjustFormula("=SUM(A1:A10)", o), "=SUM(A1:A12)");
  assert.equal(adjustFormula("=SUM(A5:A10)", o), "=SUM(A7:A12)");
  assert.equal(adjustFormula("=SUM(A:A)", o), "=SUM(A:A)");
  assert.equal(adjustFormula("=SUM(3:6)", o), "=SUM(3:8)");
  assert.equal(adjustFormula("=Other!A9+A9", o), "=Other!A9+A11");
  assert.equal(adjustFormula("=A9", { ...o, formulaSheet: "Other" }), "=A9");
  assert.equal(adjustFormula("=s!A9", { ...o, formulaSheet: "Other" }), "=s!A11");
  const c = { formulaSheet: "S", targetSheet: "S", axis: "col", index: 1, count: 1 };
  assert.equal(adjustFormula("=A1+B1+$C$1", c), "=A1+C1+$D$1");
  assert.equal(adjustFormula("=SUM(A1:C1)", c), "=SUM(A1:D1)");
  assert.equal(adjustFormula("=SUM(B:C)", c), "=SUM(C:D)");
  assert.equal(adjustFormula("=SUM(1:1)", c), "=SUM(1:1)");
});

test("adjustFormula: delete rows/cols, #REF!", () => {
  const o = { formulaSheet: "S", targetSheet: "S", axis: "row", index: 4, count: -2 }; // delete rows 5-6
  assert.equal(adjustFormula("=A4+A7", o), "=A4+A5");
  assert.equal(adjustFormula("=A5", o), "=#REF!");
  assert.equal(adjustFormula("=Sheet9!A6+A6", o), "=Sheet9!A6+#REF!");
  assert.equal(adjustFormula("=SUM(A1:A10)", o), "=SUM(A1:A8)");
  assert.equal(adjustFormula("=SUM(A5:A10)", o), "=SUM(A5:A8)");
  assert.equal(adjustFormula("=SUM(A1:A5)", o), "=SUM(A1:A4)");
  assert.equal(adjustFormula("=SUM(A5:A6)", o), "=SUM(#REF!)");
  assert.equal(adjustFormula("=SUM($A$7:$B$9)", o), "=SUM($A$5:$B$7)");
  const c = { formulaSheet: "S", targetSheet: "S", axis: "col", index: 0, count: -1 };
  assert.equal(adjustFormula("=A1+B1", c), "=#REF!+A1");
  assert.equal(adjustFormula("=SUM(A1:C1)", c), "=SUM(A1:B1)");
  assert.equal(adjustFormula("=SUM(A:A)", c), "=SUM(#REF!)");
  assert.equal(evaluateCells({ A1: adjustFormula("=SUM(A5:A6)", o) }).A1, "#REF!");
});

test("renameSheetInFormula quotes as needed", () => {
  assert.equal(renameSheetInFormula("=Sheet2!A1+sheet2!B1+A1", "Sheet2", "Data"), "=Data!A1+Data!B1+A1");
  assert.equal(renameSheetInFormula("=Sheet2!A1:B2", "Sheet2", "销售 数据"), "='销售 数据'!A1:B2");
  assert.equal(renameSheetInFormula("='销售 数据'!A1", "销售 数据", "销售"), "=销售!A1");
  assert.equal(renameSheetInFormula("=Sheet2!A1", "Sheet2", "it's"), "='it''s'!A1");
  assert.equal(renameSheetInFormula("=Sheet2!A1", "Sheet2", "A1"), "='A1'!A1");
  assert.equal(renameSheetInFormula("=Sheet2!A1", "Sheet2", "2024"), "='2024'!A1");
  assert.equal(renameSheetInFormula('="Sheet2!A1"', "Sheet2", "X"), '="Sheet2!A1"');
});

test("formulaReferences positions", () => {
  const f = "=SUM(A1:B2, Sheet2!C3) + 'x y'!$D$4 + E:E";
  const refs = formulaReferences(f);
  assert.equal(refs.length, 4);
  for (const r of refs) assert.equal(f.slice(r.start, r.end), r.text);
  assert.deepEqual(refs.map((r) => r.text), ["A1:B2", "Sheet2!C3", "'x y'!$D$4", "E:E"]);
  assert.deepEqual(refs[0], { text: "A1:B2", start: 5, end: 10, sheet: null, c0: 0, r0: 0, c1: 1, r1: 1 });
  assert.equal(refs[1].sheet, "Sheet2");
  assert.equal(refs[2].sheet, "x y");
  assert.equal(refs[3].r1, 1048575);
  assert.deepEqual(formulaReferences('="A1"'), []);
  assert.deepEqual(formulaReferences("text"), []);
});

// ---------------------------------------------------------------- metadata

test("FUNCTION_INFO covers every implemented function and every 飞书 function", () => {
  const cats = new Set(FUNCTION_CATEGORIES);
  const names = new Set(FUNCTION_INFO.map((f) => f.name));
  for (const f of FUNCTION_INFO) {
    assert.ok(cats.has(f.category), `${f.name}: ${f.category}`);
    assert.ok(f.syntax.startsWith(f.name + "("), f.name);
    assert.ok(f.description.length > 3, f.name);
  }
  for (const n of FUNCTION_NAMES) assert.ok(names.has(n), `missing info for ${n}`);
  for (const n of names) assert.ok(FUNCTION_NAMES.includes(n), `info for unimplemented ${n}`);
  assert.equal(names.size, FUNCTION_INFO.length);
  for (const n of FEISHU_NAMES) assert.ok(names.has(n), `飞书 function ${n} missing`);
  assert.equal(FEISHU_NAMES.length, 536);
  assert.deepEqual(FUNCTION_INFO.find((f) => f.name === "PMT"), {
    name: "PMT", category: "财务", syntax: "PMT(rate, nper, pv, [fv], [type])", description: "返回年金的定期支付金额。",
  });
  assert.ok(!FUNCTION_INFO.some((f) => f.description.includes("不联网")));
});

// ---------------------------------------------------------------- 飞书 function catalogue

// Self-contained examples from 飞书《表格函数大全》 (no cell references).
const FEISHU_EXAMPLES = [
  "DATE(1969, 7, 20)",
  "DATEDIF(\"1969-7-16\", \"1969-7-24\", \"Y\")",
  "DATEVALUE(\"1969-7-20\")",
  "DAY(\"1969-7-20\")",
  "DAYS(\"1969-7-24\", \"1969-7-16\")",
  "EDATE(\"7/20/1969\", 1)",
  "EOMONTH(\"7/20/1969\", 1)",
  "EPOCHTODATE(1655906568893, 2)",
  "HOUR(\"11:40:59\")",
  "ISOWEEKNUM(\"1969-7-20\")",
  "MINUTE(\"11:40:59\")",
  "MONTH(\"1969-7-20\")",
  "NOW()",
  "SECOND(\"11:40:59\")",
  "TIME(11, 40, 59)",
  "TIMEVALUE(\"8:20:00 PM\")",
  "TODAY()",
  "WEEKDAY(\"1969-7-20\", 1)",
  "WEEKNUM(\"1969-7-20\", 1)",
  "YEAR(\"1969-7-20\")",
  "YEARFRAC(DATE(1969,7,16),DATE(1969,7,24),1)",
  "ISDATE(\"1969-7-20\")",
  "ISEMAIL(\"simple@example.com\")",
  "ISURL(\"http://www.example.com\")",
  "NA()",
  "FALSE()",
  "IFERROR(\"没有错误\", \"错误\")",
  "LAMBDA(x, x+1)",
  "MAKEARRAY(3, 4, LAMBDA(row_index, column_index, row_index*column_index))",
  "NOT(TRUE)",
  "TRUE()",
  "XOR(TRUE, FALSE, TRUE)",
  "ADDRESS(1, 2, 4, FALSE, \"Sheet1\")",
  "CHOOSE(2, \"A\", \"B\")",
  "IMPORTRANGE(\"Explore example \", \"A1:D21\")",
  "INDIRECT(\"B\"&\"10\", TRUE)",
  "TRANSPOSE({1,2;3,4;5,6})",
  "ABS(-2)",
  "ACOS(0)",
  "ACOSH(2)",
  "ACOT(0)",
  "ACOTH(2)",
  "ARABIC(\"XIV\")",
  "ASIN(0)",
  "ASINH(0.9)",
  "ATAN(0)",
  "ATANH(0.9)",
  "BASE(19, 2, 6)",
  "CEILING(23.25, 0.1)",
  "CEILING.MATH(-26.2, 10, 1)",
  "CEILING.PRECISE(-23.25, 0.1)",
  "COMBIN(4, 2)",
  "COMBINA(5, 3)",
  "COS(3.14)",
  "COSH(0.48)",
  "COT(3.14)",
  "COTH(2)",
  "CSC(1.57)",
  "CSCH(2)",
  "DECIMAL(101,2)",
  "DEGREES(3.14)",
  "EVEN(3)",
  "EXP(2)",
  "FACT(3)",
  "FACTDOUBLE(3)",
  "FLOOR(23.25, 0.1)",
  "FLOOR.MATH(-26.2, 10, 1)",
  "FLOOR.PRECISE(-23.25, 0.1)",
  "INT(99.44)",
  "ISEVEN(4)",
  "ISO.CEILING(-23.25, 0.1)",
  "ISODD(4)",
  "LN(100)",
  "LOG(128, 2)",
  "MOD(10, 4)",
  "MROUND(21, 14)",
  "MULTINOMIAL(1, 2)",
  "MUNIT(2)",
  "ODD(2)",
  "PI()",
  "POWER(4, 0.5)",
  "QUOTIENT(4, 2)",
  "RADIANS(270)",
  "RAND()",
  "RANDARRAY(5, 3, 1, 100)",
  "RANDBETWEEN(1, 10)",
  "ROMAN(499,0)",
  "ROUND(99.44, 1)",
  "ROUNDDOWN(99.44, 1)",
  "ROUNDUP(99.44, 1)",
  "SEC(3.14)",
  "SECH(2)",
  "SEQUENCE(2, 2, 1, 1)",
  "SIGN(-42)",
  "SIN(3.14)",
  "SINH(2)",
  "SQRT(9)",
  "SQRTPI(9)",
  "TAN(3.14)",
  "TANH(1)",
  "TRUNC(3.141592654, 2)",
  "ADD(2, 3)",
  "CONCAT(\"你好\", \"再见\")",
  "CONCATENATE(\"你好\", \"再见\")",
  "DIVIDE(4, 2)",
  "EQ(1, 2)",
  "GT(5, 2)",
  "GTE(5, 3)",
  "ISBETWEEN(5, 4.5, 7.9, TRUE, TRUE)",
  "LT(3, 6)",
  "LTE(3, 6)",
  "MINUS(8, 3)",
  "MULTIPLY(6, 7)",
  "NE(6, 7)",
  "POW(4, 0.5)",
  "UMINUS(-4)",
  "UNARY_PERCENT(0.5)",
  "UPLUS(-4)",
  "AVEDEV(1, 2)",
  "BETA.DIST(0.65, 1.234, 7, TRUE, 0.5, 3)",
  "BETA.INV(0.65, 1.234, 7, 1, 3)",
  "BETADIST(0.65, 1.234, 7, 0.5, 3)",
  "BETAINV(0.65, 1.234, 7, 1, 3)",
  "BINOM.DIST(3, 7, 0.4, FALSE)",
  "BINOM.DIST.RANGE(100, 0.5, 45)",
  "BINOM.INV(100,0.005,0.8)",
  "BINOMDIST(3, 7, 0.4, FALSE)",
  "CHIDIST(3.45, 2)",
  "CHIINV(0.42, 2)",
  "CHISQ.DIST(3.45, 2, TRUE)",
  "CHISQ.DIST.RT(3.45, 2)",
  "CHISQ.INV(0.42, 2)",
  "CHISQ.INV.RT(0.42, 2)",
  "CONFIDENCE(0.05, 1.6, 250)",
  "CONFIDENCE.NORM(0.05, 1.6, 250)",
  "CONFIDENCE.T(0.05, 1.6, 250)",
  "CONVERT(5.1, \"g\", \"kg\")",
  "CRITBINOM(100,0.005,0.8)",
  "DEVSQ(1, 2)",
  "EXPON.DIST(4, 0.5, FALSE)",
  "EXPONDIST(4, 0.5, FALSE)",
  "F.DIST(15.35, 7, 6, TRUE)",
  "F.DIST.RT(15.35, 7, 6)",
  "F.INV(0.42, 2, 3)",
  "F.INV.RT(0.42, 2, 3)",
  "FDIST(15.35, 7, 6)",
  "FINV(0.42, 2, 3)",
  "FISHER(0.962)",
  "FISHERINV(0.962)",
  "GAMMA(4)",
  "GAMMA.DIST(4.79, 1.234, 7, TRUE)",
  "GAMMA.INV(0.65, 4, 2)",
  "GAMMADIST(4.79, 1.234, 7, TRUE)",
  "GAMMAINV(0.65, 4, 2)",
  "GAMMALN(4)",
  "GAMMALN.PRECISE(4)",
  "GAUSS(1)",
  "GEOMEAN(1, 2)",
  "HARMEAN(1, 2)",
  "HYPGEOM.DIST(4, 12, 20, 40, TRUE)",
  "HYPGEOMDIST(4, 12, 20, 40)",
  "KURT(1,2,3,4)",
  "LOGINV(0.4, 4, 6)",
  "LOGNORM.DIST(4, 4, 6)",
  "LOGNORM.INV(0.4, 4, 6)",
  "LOGNORMDIST(4, 4, 6)",
  "NEGBINOM.DIST(4, 2, 0.1, FALSE)",
  "NEGBINOMDIST(4, 2, 0.1)",
  "NORM.DIST(1, 0, 1, TRUE)",
  "NORM.INV(0.75, 1, 4)",
  "NORM.S.DIST(2.4 ,TRUE)",
  "NORM.S.INV(0.75)",
  "NORMDIST(1, 0, 1, TRUE)",
  "NORMINV(0.75, 1, 4)",
  "NORMSDIST(2.4)",
  "NORMSINV(0.75)",
  "PERMUT(4, 2)",
  "PERMUTATIONA(4, 2)",
  "PHI(0.25)",
  "POISSON(1, 2, TRUE)",
  "POISSON.DIST(1, 2, TRUE)",
  "SKEW(1, 2, 3)",
  "SKEW.P(1, 2, 3)",
  "STANDARDIZE(96, 80, 6.7)",
  "STDEV(1, 2)",
  "STDEV.P(1, 2)",
  "STDEV.S(1, 2)",
  "STDEVA(1, 2)",
  "STDEVP(1, 2)",
  "STDEVPA(1, 2)",
  "T.DIST(1, 30, TRUE)",
  "T.DIST.2T(1, 30)",
  "T.DIST.RT(1, 30)",
  "T.INV(0.35, 1)",
  "T.INV.2T(0.35, 1)",
  "TDIST(1, 30, 1)",
  "TINV(0.35, 1)",
  "VAR(1, 2)",
  "VAR.P(1, 2)",
  "VAR.S(1, 2)",
  "VARA(1, 2)",
  "VARP(1, 2)",
  "VARPA(1, 2)",
  "WEIBULL(2.4, 2, 3, TRUE)",
  "WEIBULL.DIST(2.4, 2, 3, TRUE)",
  "ASC(\"カタカナ\")",
  "BAHTTEXT (10)",
  "CHAR(97)",
  "CLEAN(\"AF\"&CHAR(31))",
  "CODE(\"a\")",
  "DBCS(\"Sheet\")",
  "DOLLAR(1.2351, 4)",
  "ENCODEURL(\"https://www.feishu.cn/\")",
  "EXACT(\"你好\", \"再见\")",
  "FIND(\"def\", \"abcdefg\", 2)",
  "FINDB(\"表格\", \"在线表格\", 2)",
  "FIXED(966364281, 4, TRUE)",
  "HYPERLINK(\"https://www.example.com/\", \"example\")",
  "JIS(\"Sheet\")",
  "JOIN(\" and-a \",{1,2,\"1 2 3 4\"})",
  "LEFT(\"在线表格\", 2)",
  "LEFTB(\"在线表格\", 2)",
  "LEN(\"在线表格\")",
  "LENB(\"你好\")",
  "LOWER(\"LOREM IPSUM\")",
  "MID(\"在线表格\", 1, 2)",
  "MIDB(\"在线表格\", 1, 2)",
  "NUMBERVALUE(\"3.5%\")",
  "PROPER(\"sheets\")",
  "REGEXMATCH(\"Sheets\", \"S.e\")",
  "REGEXREPLACE(\"abcedfg\", \"a.*d\", \"xyz\")",
  "REPLACE(\"abcdefg\", 1, 6, \"xyz\")",
  "REPLACEB(\"在线表格\", 1, 2, \"智能\")",
  "REPT(\"ha\",4)",
  "RIGHT(\"在线表格\", 2)",
  "RIGHTB(\"在线表格\", 2)",
  "SEARCH(\"def\", \"abcdefg\", 2)",
  "SEARCHB(\"表格\", \"在线表格\", 2)",
  "SPLIT(\"1,2,3\", \",\")",
  "SUBSTITUTE(\"abcdefg\", \"cde\", \"xyz\", 1)",
  "TEXT(43663, \"MM/DD/YYYY\")",
  "TEXTAFTER(\"强大的在线表格\",\"强大的\")",
  "TEXTBEFORE(\"强大的在线表格\",\"在线表格\")",
  "TEXTJOIN(\" \", TRUE, \"你好\", \"再见\")",
  "TEXTSPLIT(\"苹果、香蕉\",\"、\")",
  "TO_DATE(25405)",
  "TO_DOLLARS(10,000)",
  "TO_PERCENT(0.40826)",
  "TO_PURE_NUMBER(50%)",
  "TO_TEXT(24)",
  "TRIM(\" lorem ipsum\")",
  "UNICHAR(68)",
  "UNICODE(\"A\")",
  "UPPER(\"lorem ipsum\")",
  "VALUE(\"123\")",
  "ACCRINT(\"2010-1-1\", \"2010-2-1\", \"2012-12-31\", 5%, 100, 4, 0)",
  "ACCRINTM(\"12/31/1969\", \"12/31/1999\", 5%, 100, 0)",
  "AMORLINC(1000, \"1969-7-20\", \"1969-8-20\", 100, 6, 15%, 0)",
  "COUPDAYBS(\"2010-2-1\", \"2019-12-31\", 4, 0)",
  "COUPDAYS(\"2010-2-1\", \"2019-12-31\", 4, 0)",
  "COUPDAYSNC(\"2010-2-1\", \"2019-12-31\", 4, 0)",
  "COUPNCD(\"2010-2-1\", \"2019-12-31\", 4, 0)",
  "COUPNUM(\"2010-2-1\", \"2019-12-31\", 4, 0)",
  "COUPPCD(\"2010-2-1\", \"2019-12-31\", 4, 0)",
  "CUMIPMT(1.2%, 12, 100, 1, 5, 0)",
  "CUMPRINC(12%, 12, 100, 1, 5, 0)",
  "DB(100, 50, 10, 2, 10)",
  "DDB(100, 50, 10, 2, 2.25)",
  "DISC(\"2010-1-2\", \"2039-12-31\", 90, 100, 0)",
  "DOLLARDE(100.1, 32)",
  "DOLLARFR(100.125,32)",
  "DURATION(\"1/2/2010\", \"12/31/2039\", 3%, 1.2, 2, 0)",
  "EFFECT(3%, 12)",
  "FV(2%, 12, 100, 400, 0)",
  "INTRATE(DATE(2010,01,02),DATE(2019,12,31),90,140,2)",
  "IPMT(1%, 1, 360, 100000, 30000, 0)",
  "ISPMT(15%, 2, 5, 1000)",
  "MDURATION(\"1/2/2010\", \"12/31/2039\", 3%, 1.2%, 2, 0)",
  "NOMINAL(4%, 12)",
  "NPER(2%, -50, 1000, 2000, 0)",
  "NPV(8%, 200, 250)",
  "ODDFPRICE(\"2008/11/11\", \"2021/3/1\", \"2008/10/15\", \"2009/3/1\", 5.75%, 6%, 100, 2, 1)",
  "ODDFYIELD(\"2008/11/11\", \"2021/3/1\", \"2008/10/15\", \"2009/3/1\", 5.75%, 84.5, 100, 2, 1)",
  "ODDLPRICE(\"2008-2-7\", \"2008-6-15\", \"2007-12-24\", 3.75%, 4.05%, 100, 2, 0)",
  "ODDLYIELD(\"2008-4-20\", \"2008-6-15\", \"2007-12-24\", 3.75%, 998, 100, 2, 0)",
  "PDURATION(0.25, 100, 200)",
  "PMT(1%, 360, 100000, 0, 0)",
  "PPMT(1%, 1, 360, 100000, 0, 0)",
  "PRICE(\"2010-1-2\", \"2039-12-31\", 3%, 1.2, 100, 2, 0)",
  "PRICEDISC(\"2010-1-2\", \"2039-12-31\", 3%, 100, 0)",
  "PRICEMAT(\"2010-1-2\", \"2039-12-31\", \"2010-1-1\", 3, 1.2, 0)",
  "PV(2%, 12, 100, 0, 0)",
  "RATE(12, -100, 400, 0, 0, 1%)",
  "RECEIVED(\"2010-2-1\", \"2019-12-31\", 1000, 0.05, 0)",
  "RRI(3.25, 100, 200)",
  "SLN(100, 50, 10)",
  "SYD(100, 50, 10, 2)",
  "TBILLEQ(\"2010-1-2\", \"2010-12-31\", 9%)",
  "TBILLPRICE(\"2010-1-2\", \"2010-12-31\", 2.5%)",
  "TBILLYIELD(\"2010-1-2\", \"2010-12-31\", 98.45)",
  "VDB(100, 10, 20, 10, 11, 2, TRUE)",
  "YIELD(\"2010-1-2\", \"2039-12-31\", 3%, 93.45, 100, 2, 0)",
  "YIELDDISC(\"2010-1-2\", \"2010-12-31\", 98.45, 100, 0)",
  "YIELDMAT(\"2010-3-1\", \"2010-12-31\", \"2010-1-2\", 3%, 98.45, 0)",
  "BESSELI(1.5, 1)",
  "BESSELJ(1.9, 2)",
  "BESSELK(1.5, 1)",
  "BESSELY(2.5, 1)",
  "BITAND(9, 5)",
  "BITLSHIFT(9, 2)",
  "BITOR(9, 5)",
  "BITRSHIFT(18, 2)",
  "BITXOR(9, 5)",
  "COMPLEX(1, 2, \"j\")",
  "DELTA(5, 4)",
  "ERF(-2.3, -0.7)",
  "ERF.PRECISE(0.745)",
  "ERFC(2)",
  "ERFC.PRECISE(2)",
  "GESTEP(5, 2)",
  "IMABS(\"3+4i\")",
  "IMAGINARY(\"4+9i\")",
  "IMARGUMENT(\"2+3i\")",
  "IMCONJUGATE(\"4+9i\")",
  "IMCOS(\"2+3i\")",
  "IMCOSH(\"2+3i\")",
  "IMCOT(\"2+3i\")",
  "IMCOTH(\"2+3i\")",
  "IMCSC(\"2+3i\")",
  "IMCSCH(\"2+3i\")",
  "IMDIV(\"11+16i\", \"3+2i\")",
  "IMEXP(\"2+3i\")",
  "IMLN(\"2+3i\")",
  "IMLOG(\"100 + 10i\", 10)",
  "IMPOWER(\"2+3i\", 1.7)",
  "IMREAL(\"2+3i\")",
  "IMSEC(\"2+3i\")",
  "IMSECH(\"2+3i\")",
  "IMSIN(\"2+3i\")",
  "IMSINH(\"2+3i\")",
  "IMSQRT(\"2+3i\")",
  "IMSUB(\"4+9i\", \"3+2i\")",
  "IMTAN(\"2+3i\")",
  "IMTANH(\"2+3i\")",
  "IMAGE(\"https://www.example.com/image.png\", 4, 50, 101)",
  "IMPORTDATA(\"http://www.example.com/data.csv\", \",\", \"en_US\")",
  "IMPORTFEED(\"http://news.example.com\", \"items\", FALSE, 11)",
  "IMPORTHTML(\"http://www.example.com\", \"table\", 5, \"en_US\")",
  "IMPORTXML(\"https://www.example.com\", \"//a/@href\", \"en_US\")",
  "REGEXEXTRACT(\"abcedfg\", \"c.*f\")",
];
const FEISHU_NAMES = "DATE DATEDIF DATEVALUE DAY DAYS DAYS360 EDATE EOMONTH EPOCHTODATE HOUR ISOWEEKNUM MINUTE MONTH NETWORKDAYS NETWORKDAYS.INTL NOW SECOND TIME TIMEVALUE TODAY WEEKDAY WEEKNUM WORKDAY WORKDAY.INTL YEAR YEARFRAC DAVERAGE DCOUNT DCOUNTA DGET DMAX DMIN DPRODUCT DSTDEV DSTDEVP DSUM DVAR DVARP CELL ERROR.TYPE ISBLANK ISDATE ISEMAIL ISERR ISERROR ISFORMULA ISLOGICAL ISNA ISNONTEXT ISNUMBER ISOMITTED ISREF ISTEXT ISURL N NA SHEET SHEETS TYPE AND BYCOL BYROW FALSE IF IFERROR IFNA IFS LAMBDA LET MAKEARRAY MAP NOT OR REDUCE SCAN SWITCH TRUE XOR ADDRESS AREAS CHOOSE CHOOSECOLS CHOOSEROWS COLUMN COLUMNS DROP EXPAND FILTER FORMULATEXT GETPIVOTDATA HLOOKUP HSTACK IMPORTRANGE INDEX INDIRECT LOOKUP MATCH OFFSET ROW ROWS SORT SORTBY SORTN TAKE TOCOL TOROW TRANSPOSE VLOOKUP VSTACK WRAPCOLS WRAPROWS XMATCH ABS ACOS ACOSH ACOT ACOTH AGGREGATE ARABIC ASIN ASINH ATAN ATAN2 ATANH BASE CEILING CEILING.MATH CEILING.PRECISE COMBIN COMBINA COS COSH COT COTH COUNTBLANK COUNTUNIQUE CSC CSCH DECIMAL DEGREES EVEN EXP FACT FACTDOUBLE FLATTEN FLOOR FLOOR.MATH FLOOR.PRECISE GCD INT ISEVEN ISO.CEILING ISODD LCM LN LOG LOG10 MDETERM MINVERSE MMULT MOD MROUND MULTINOMIAL MUNIT ODD PI POWER PRODUCT QUOTIENT RADIANS RAND RANDARRAY RANDBETWEEN ROMAN ROUND ROUNDDOWN ROUNDUP SEC SECH SEQUENCE SERIESSUM SIGN SIN SINH SQRT SQRTPI SUBTOTAL SUM SUMIF SUMIFS SUMPRODUCT SUMSQ SUMX2MY2 SUMX2PY2 SUMXMY2 TAN TANH TRUNC ADD CONCAT CONCATENATE DIVIDE EQ GT GTE ISBETWEEN LT LTE MINUS MULTIPLY NE POW UMINUS UNARY_PERCENT UPLUS AVEDEV AVERAGE AVERAGE.WEIGHTED AVERAGEA AVERAGEIF AVERAGEIFS BETA.DIST BETA.INV BETADIST BETAINV BINOM.DIST BINOM.DIST.RANGE BINOM.INV BINOMDIST CHIDIST CHIINV CHISQ.DIST CHISQ.DIST.RT CHISQ.INV CHISQ.INV.RT CHISQ.TEST CHITEST CONFIDENCE CONFIDENCE.NORM CONFIDENCE.T CONVERT CORREL COUNT COUNTA COUNTIF COUNTIFS COVAR COVARIANCE.P COVARIANCE.S CRITBINOM DEVSQ EXPON.DIST EXPONDIST F.DIST F.DIST.RT F.INV F.INV.RT F.TEST FDIST FINV FISHER FISHERINV FORECAST FORECAST.LINEAR FREQUENCY FTEST GAMMA GAMMA.DIST GAMMA.INV GAMMADIST GAMMAINV GAMMALN GAMMALN.PRECISE GAUSS GEOMEAN GROWTH HARMEAN HYPGEOM.DIST HYPGEOMDIST INTERCEPT KURT LARGE LINEST LOGEST LOGINV LOGNORM.DIST LOGNORM.INV LOGNORMDIST MARGINOFERROR MAX MAXA MAXIFS MEDIAN MIN MINA MINIFS MODE MODE.MULT MODE.SNGL NEGBINOM.DIST NEGBINOMDIST NORM.DIST NORM.INV NORM.S.DIST NORM.S.INV NORMDIST NORMINV NORMSDIST NORMSINV PEARSON PERCENTILE PERCENTILE.EXC PERCENTILE.INC PERCENTRANK PERCENTRANK.EXC PERCENTRANK.INC PERMUT PERMUTATIONA PHI POISSON POISSON.DIST PROB QUARTILE QUARTILE.EXC QUARTILE.INC RANK RANK.AVG RANK.EQ RSQ SKEW SKEW.P SLOPE SMALL STANDARDIZE STDEV STDEV.P STDEV.S STDEVA STDEVP STDEVPA STEYX T.DIST T.DIST.2T T.DIST.RT T.INV T.INV.2T T.TEST TDIST TINV TREND TRIMMEAN TTEST VAR VAR.P VAR.S VARA VARP VARPA WEIBULL WEIBULL.DIST Z.TEST ZTEST ARRAYTOTEXT ASC BAHTTEXT CHAR CLEAN CODE DBCS DOLLAR ENCODEURL EXACT FIND FINDB FIXED HYPERLINK JIS JOIN LEFT LEFTB LEN LENB LOWER MID MIDB NUMBERVALUE PROPER REGEXMATCH REGEXREPLACE REPLACE REPLACEB REPT RIGHT RIGHTB SEARCH SEARCHB SPLIT SUBSTITUTE T TEXT TEXTAFTER TEXTBEFORE TEXTJOIN TEXTSPLIT TO_DATE TO_DOLLARS TO_PERCENT TO_PURE_NUMBER TO_TEXT TRIM UNICHAR UNICODE UPPER VALUE VALUETOTEXT ACCRINT ACCRINTM AMORLINC COUPDAYBS COUPDAYS COUPDAYSNC COUPNCD COUPNUM COUPPCD CUMIPMT CUMPRINC DB DDB DISC DOLLARDE DOLLARFR DURATION EFFECT FV FVSCHEDULE INTRATE IPMT IRR ISPMT MDURATION MIRR NOMINAL NPER NPV ODDFPRICE ODDFYIELD ODDLPRICE ODDLYIELD PDURATION PMT PPMT PRICE PRICEDISC PRICEMAT PV RATE RECEIVED RRI SLN SYD TBILLEQ TBILLPRICE TBILLYIELD VDB XIRR XNPV YIELD YIELDDISC YIELDMAT BESSELI BESSELJ BESSELK BESSELY BIN2DEC BIN2HEX BIN2OCT BITAND BITLSHIFT BITOR BITRSHIFT BITXOR COMPLEX DEC2BIN DEC2HEX DEC2OCT DELTA ERF ERF.PRECISE ERFC ERFC.PRECISE GESTEP HEX2BIN HEX2DEC HEX2OCT IMABS IMAGINARY IMARGUMENT IMCONJUGATE IMCOS IMCOSH IMCOT IMCOTH IMCSC IMCSCH IMDIV IMEXP IMLN IMLOG IMLOG10 IMLOG2 IMPOWER IMPRODUCT IMREAL IMSEC IMSECH IMSIN IMSINH IMSQRT IMSUB IMSUM IMTAN IMTANH OCT2BIN OCT2DEC OCT2HEX ARRAYFORMULA ARRAY_CONSTRAIN IMAGE IMPORTDATA IMPORTFEED IMPORTHTML IMPORTXML QUERY REGEXEXTRACT UNIQUE XLOOKUP".split(" ");

test("every self-contained 飞书 example evaluates (no #NAME?, no crash)", () => {
  assert.ok(FEISHU_EXAMPLES.length > 300);
  for (const ex of FEISHU_EXAMPLES) {
    let v;
    assert.doesNotThrow(() => (v = calc("=" + ex)), ex);
    assert.notEqual(v, "#NAME?", ex);
    assert.notEqual(v, undefined, ex);
  }
});

// Known Excel / 飞书 results (relative tolerance 2e-6, i.e. the precision Excel's docs print).
const D = (y, m, d) => `DATE(${y},${m},${d})`;
const KNOWN = [
  ["PMT(0.05/12,360,200000)", -1073.6432460242797],
  ["NORM.S.DIST(1,TRUE)", 0.841344746068543],
  ["NORM.DIST(42,40,1.5,TRUE)", 0.908788780274132],
  ["NORM.INV(0.908789,40,1.5)", 42.00000201],
  ["T.DIST(60,1,TRUE)", 0.994695326367310],
  ["T.DIST.2T(1.959999998,60)", 0.054644930],
  ["T.INV(0.75,2)", 0.816496580927726],
  ["T.INV.2T(0.546449,60)", 0.606533075],
  ["CHISQ.DIST(0.5,1,TRUE)", 0.520499877813047],
  ["CHISQ.INV(0.93,1)", 3.283020286759530],
  ["CHISQ.DIST.RT(18.307,10)", 0.050000589],
  ["F.DIST(15.2069,6,4,TRUE)", 0.989999897],
  ["F.INV(0.01,6,4)", 0.109309914],
  ["BETA.DIST(2,8,10,TRUE,1,3)", 0.685470581],
  ["BETA.INV(0.685470581,8,10,1,3)", 2],
  ["BINOM.DIST(6,10,0.5,FALSE)", 0.205078125],
  ["BINOM.INV(6,0.5,0.75)", 4],
  ["GAMMA.DIST(10.00001131,9,2,FALSE)", 0.0326391304],
  ["GAMMA.DIST(10.00001131,9,2,TRUE)", 0.068094],
  ["GAMMA.INV(0.068094,9,2)", 10.0000112],
  ["GAMMA(2.5)", 1.329340388],
  ["HYPGEOM.DIST(1,4,8,20,TRUE)", 0.465428277],
  ["LOGNORM.DIST(4,3.5,1.2,TRUE)", 0.0390836],
  ["NEGBINOM.DIST(10,5,0.25,TRUE)", 0.3135141],
  ["POISSON.DIST(2,5,TRUE)", 0.124652019],
  ["WEIBULL.DIST(105,20,100,TRUE)", 0.929581],
  ["EXPON.DIST(0.2,10,TRUE)", 0.86466472],
  ["CONFIDENCE.NORM(0.05,2.5,50)", 0.692951912],
  ["CONFIDENCE.T(0.05,1,50)", 0.284196855],
  ["KURT(3,4,5,2,3,4,5,6,4,7)", -0.151799637],
  ["SKEW(3,4,5,2,3,4,5,6,4,7)", 0.359543071],
  ["SKEW.P(3,4,5,2,3,4,5,6,4,7)", 0.303193339],
  ["ERF(0.745)", 0.707928920],
  ["ERFC(1)", 0.157299207],
  ["GAUSS(2)", 0.477249868],
  ["PHI(0.75)", 0.301137432],
  ["BINOM.DIST.RANGE(60,0.75,48)", 0.083974967],
  ["BINOM.DIST.RANGE(60,0.75,45,50)", 0.523629793],
  ["PROB({0,1,2,3},{0.2,0.3,0.1,0.4},2)", 0.1],
  ["Z.TEST({3,6,7,8,6,5,4,2,1,9},4)", 0.090574197],
  ["T.TEST({3,4,5,8,9,1,2,4,5},{6,19,3,2,14,4,5,17,1},2,1)", 0.196016],
  ["F.TEST({6,7,9,15,21},{20,28,31,38,40})", 0.648317847],
  ["FISHER(0.75)", 0.972955075],
  ["IRR({-70000,12000,15000,18000,21000})", -0.021244848],
  ["IRR({-70000,12000,15000,18000,21000,26000})", 0.086630948],
  ["XIRR({-10000,2750,4250,3250,2750},{39448,39508,39751,39859,39904})", 0.373362535],
  ["XNPV(0.09,{-10000,2750,4250,3250,2750},{39448,39508,39751,39859,39904})", 2086.647602],
  ["MIRR({-120000,39000,30000,21000,37000,46000},0.1,0.12)", 0.126094],
  ["NPV(10%,-10000,3000,4200,6800)", 1188.443412],
  ["FVSCHEDULE(1,{0.09,0.11,0.1})", 1.33089],
  ["CUMIPMT(0.09/12,30*12,125000,13,24,0)", -11135.23213],
  ["CUMPRINC(0.09/12,360,125000,13,24,0)", -934.1071234],
  ["RATE(4*12,-200,8000)", 0.007701472],
  ["NPER(0.12/12,-100,-1000,10000,1)", 59.6738657],
  ["ISPMT(0.1/12,1,3*12,8000000)", -64814.81481],
  ["EFFECT(0.0525,4)", 0.053542667],
  ["NOMINAL(0.053543,4)", 0.05250032],
  ["PDURATION(2.5%,2000,2200)", 3.859866163],
  ["RRI(96,10000,11000)", 0.000993307376],
  ["DOLLARDE(1.02,16)", 1.125],
  ["DOLLARFR(1.125,16)", 1.02],
  ["DB(1000000,100000,6,1,7)", 186083.3333],
  ["DB(1000000,100000,6,7,7)", 15845.0984],
  ["DDB(2400,300,10*365,1)", 1.315068493],
  ["DDB(2400,300,10,2,1.5)", 306],
  ["VDB(2400,300,10*365,0,1)", 1.315068493],
  ["VDB(2400,300,10,0,0.875,1.5)", 315],
  ["VDB(2400,300,10*12,6,18)", 396.306053],
  ["SYD(30000,7500,10,1)", 4090.909091],
  ["AMORLINC(2400,39679,39813,300,1,0.15,1)", 360],
  ["PRICE(" + D(2008,2,15) + "," + D(2017,11,15) + ",5.75%,6.5%,100,2,0)", 94.63436162],
  ["YIELD(" + D(2008,2,15) + "," + D(2016,11,15) + ",5.75%,95.04287,100,2,0)", 0.065],
  ["DURATION(" + D(2018,7,1) + "," + D(2048,1,1) + ",8%,9%,2,1)", 10.91914532],
  ["MDURATION(" + D(2008,1,1) + "," + D(2016,1,1) + ",8%,9%,2,1)", 5.735669814],
  ["ACCRINT(39508,39691,39569,0.1,1000,2,0)", 16.66666667],
  ["ACCRINTM(39539,39614,0.1,1000,3)", 20.54794521],
  ["COUPDAYBS(" + D(2011,1,25) + "," + D(2011,11,15) + ",2,1)", 71],
  ["COUPDAYS(" + D(2011,1,25) + "," + D(2011,11,15) + ",2,1)", 181],
  ["COUPDAYSNC(" + D(2011,1,25) + "," + D(2011,11,15) + ",2,1)", 110],
  ["COUPNCD(" + D(2011,1,25) + "," + D(2011,11,15) + ",2,1)", 40678],
  ["COUPNUM(" + D(2007,1,25) + "," + D(2008,11,15) + ",2,1)", 4],
  ["COUPPCD(" + D(2011,1,25) + "," + D(2011,11,15) + ",2,1)", 40497],
  ["DISC(" + D(2018,1,25) + "," + D(2018,6,15) + ",97.975,100,1)", 0.052420213],
  ["INTRATE(" + D(2008,2,15) + "," + D(2008,5,15) + ",1000000,1014420,2)", 0.05768],
  ["PRICEDISC(" + D(2008,2,16) + "," + D(2008,3,1) + ",5.25%,100,2)", 99.79583333],
  ["PRICEMAT(" + D(2008,2,15) + "," + D(2008,4,13) + "," + D(2007,11,11) + ",6.1%,6.1%,0)", 99.98449888],
  ["RECEIVED(" + D(2008,2,15) + "," + D(2008,5,15) + ",1000000,5.75%,2)", 1014584.654],
  ["TBILLEQ(" + D(2008,3,31) + "," + D(2008,6,1) + ",9.14%)", 0.094151494],
  ["TBILLPRICE(" + D(2008,3,31) + "," + D(2008,6,1) + ",9%)", 98.45],
  ["TBILLYIELD(" + D(2008,3,31) + "," + D(2008,6,1) + ",98.45)", 0.091417],
  ["YIELDDISC(" + D(2008,2,16) + "," + D(2008,3,1) + ",99.795,100,2)", 0.052822572],
  ["YIELDMAT(" + D(2008,3,15) + "," + D(2008,11,3) + "," + D(2007,11,8) + ",6.25%,100.0123,0)", 0.060954334],
  ["ODDFPRICE(" + D(2008,11,11) + "," + D(2021,3,1) + "," + D(2008,10,15) + "," + D(2009,3,1) + ",7.85%,6.25%,100,2,1)", 113.5977169],
  ["ODDFYIELD(" + D(2008,11,11) + "," + D(2021,3,1) + "," + D(2008,10,15) + "," + D(2009,3,1) + ",5.75%,84.5,100,2,0)", 0.077245542],
  ["ODDLPRICE(" + D(2008,2,7) + "," + D(2008,6,15) + "," + D(2007,10,15) + ",3.75%,4.05%,100,2,0)", 99.87828601],
  ["ODDLYIELD(" + D(2008,4,20) + "," + D(2008,6,15) + "," + D(2007,12,24) + ",3.75%,99.875,100,2,0)", 0.0451922356],
  ["YEARFRAC(" + D(2012,1,1) + "," + D(2012,7,30) + ")", 0.580555556],
  ["YEARFRAC(" + D(2012,1,1) + "," + D(2012,7,30) + ",1)", 0.576502732],
  ["YEARFRAC(" + D(2012,1,1) + "," + D(2012,7,30) + ",3)", 0.57808219],
  ["DAYS360(" + D(2011,1,30) + "," + D(2011,2,1) + ")", 1],
  ["DAYS360(" + D(2011,1,1) + "," + D(2011,12,31) + ")", 360],
  ["BESSELI(1.5,1)", 0.981666428],
  ["BESSELJ(1.9,2)", 0.329925829],
  ["BESSELK(1.5,1)", 0.277387804],
  ["BESSELY(2.5,1)", 0.145918138],
  ["GAMMALN(4)", 1.791759469],
  ["LINEST({1,9,5,7},{0,4,2,3})", 2],
  ["FORECAST(30,{6,7,9,15,21},{20,28,31,38,40})", 10.60725308],
  ["SLOPE({2,3,9,1,8,7,5},{6,5,11,7,5,4,4})", 0.305555556],
  ["INTERCEPT({2,3,9,1,8},{6,5,11,7,5})", 0.048387097],
  ["STEYX({2,3,9,1,8,7,5},{6,5,11,7,5,4,4})", 3.305718950],
  ["PEARSON({9,7,5,3,1},{10,6,1,5,3})", 0.699379],
  ["RSQ({2,3,9,1,8,7,5},{6,5,11,7,5,4,4})", 0.05795019],
  ["COVARIANCE.S({2,4,8},{5,11,12})", 9.666666667],
  ["PERCENTRANK.INC({13,12,11,8,4,3,2,1,1,1},2)", 0.333],
  ["PERCENTRANK.INC({13,12,11,8,4,3,2,1,1,1},5)", 0.583],
  ["PERCENTRANK.EXC({1,2,3,6,6,6,7,8,9},7)", 0.7],
  ["PERCENTRANK.EXC({1,2,3,6,6,6,7,8,9},5.43)", 0.381],
  ["PERCENTILE.EXC({1,2,3,6,6,6,7,8,9},0.25)", 2.5],
  ["QUARTILE.EXC({6,7,15,36,39,40,41,42,43,47,49},1)", 15],
  ["RANK.AVG(94,{89,88,92,101,94,97,95})", 4],
  ["TRIMMEAN({4,5,6,7,2,3,4,5,1,2,3},0.2)", 3.777777778],
  ["GEOMEAN(4,5,8,7,11,4,3)", 5.476986969],
  ["HARMEAN(4,5,8,7,11,4,3)", 5.028375962],
  ["DEVSQ(4,5,8,7,11,4,3)", 48],
  ["AVEDEV(4,5,6,7,5,4,3)", 1.020408163],
  ["CHISQ.TEST({58,35;11,25;10,23},{45.35,47.65;17.56,18.44;16.09,16.91})", 0.000308192],
  ["MDETERM({1,3,8,5;1,3,6,1;1,1,1,0;7,3,10,2})", 88],
  ["SUMX2MY2({2,3,9,1,8,7,5},{6,5,11,7,5,4,4})", -55],
  ["SUMXMY2({2,3,9,1,8,7,5},{6,5,11,7,5,4,4})", 79],
  ["SERIESSUM(PI()/4,0,2,{1,-0.5,0.041666667,-0.001388889})", 0.707103215],
  ["MULTINOMIAL(2,3,4)", 1260],
  ["COMBINA(4,3)", 20],
  ["FACTDOUBLE(7)", 105],
  ["ROMAN(499,1)", "LDVLIV"], ["ROMAN(499,2)", "XDIX"], ["ROMAN(499,3)", "VDIV"], ["ROMAN(499,4)", "ID"], ["ROMAN(1999)", "MCMXCIX"],
  ["ARABIC(\"mcmxii\")", 1912],
  ["BIN2HEX(11111011,4)", "00FB"], ["BIN2HEX(1110)", "E"], ["BIN2HEX(1111111111)", "FFFFFFFFFF"],
  ["BIN2DEC(1111111111)", -1], ["DEC2BIN(-100)", "1110011100"], ["DEC2HEX(-54)", "FFFFFFFFCA"], ["DEC2OCT(-100)", "7777777634"],
  ["HEX2DEC(\"FFFFFFFF5B\")", -165], ["HEX2BIN(\"FFFFFFFE00\")", "1000000000"], ["OCT2HEX(\"7777777533\")", "FFFFFFFF5B"],
  ["IMSUM(\"3+4i\",\"5-3i\")", "8+i"], ["IMPRODUCT(\"3+4i\",\"5-3i\")", "27+11i"], ["IMDIV(\"-238+240i\",\"10+24i\")", "5+12i"],
  ["IMSQRT(\"1+i\")", "1.09868411346781+0.455089860562227i"], ["IMPOWER(\"2+3i\",3)", "-46+9.00000000000001i"],
  ["CONVERT(68,\"F\",\"C\")", 20], ["CONVERT(2.5,\"ft\",\"sec\")", "#N/A"], ["CONVERT(1,\"lbm\",\"kg\")", 0.45359237],
  ["CONVERT(CONVERT(100,\"ft\",\"m\"),\"ft\",\"m\")", 9.290304], ["CONVERT(6,\"km\",\"mi\")", 3.728227153], ["CONVERT(1,\"Gibyte\",\"Mibyte\")", 1024],
  ["CONVERT(100,\"m2\",\"ft2\")", 1076.391042],
  ["LENB(\"中a\")", 3], ["FIXED(1234.567,1)", "1,234.6"], ["FIXED(-1234.567,-1)", "-1,230"], ["FIXED(44.332)", "44.33"],
  ["DOLLAR(-1234.567,-2)", "-¥1,200"], ["NUMBERVALUE(\"2.500,27\",\",\",\".\")", 2500.27],
  ["TEXTBEFORE(\"Red riding hood's red hood\",\"red\")", "Red riding hood's "],
  ["TEXTBEFORE(\"Red riding hood's red hood\",\"red\",,1)", ""],
  ["TEXTAFTER(\"Red riding hood's red hood\",\"hood\",-1)", ""],
  ["TEXTAFTER(\"Red riding hood's red hood\",\"hood\",2)", ""],
  ["TEXTAFTER(\"Little red riding hood\",\"red\")", " riding hood"],
  ["ARRAYTOTEXT({1,\"a\";TRUE,2},1)", "{1,\"a\";TRUE,2}"], ["ARRAYTOTEXT({1,\"a\";TRUE,2})", "1, a, TRUE, 2"],
  ["BAHTTEXT(1234)", "หนึ่งพันสองร้อยสามสิบสี่บาทถ้วน"], ["BAHTTEXT(21.5)", "ยี่สิบเอ็ดบาทห้าสิบสตางค์"],
  ["ISOWEEKNUM(DATE(2012,3,9))", 10], ["NETWORKDAYS.INTL(DATE(2006,1,1),DATE(2006,1,31))", 22],
  ["NETWORKDAYS.INTL(DATE(2006,1,1),DATE(2006,2,1),7,{\"2006/1/2\",\"2006/1/16\"})", 22],
  ["NETWORKDAYS.INTL(DATE(2006,2,28),DATE(2006,1,31))", -21],
  ["NETWORKDAYS.INTL(DATE(2006,1,1),DATE(2006,2,1),\"0010001\",{\"2006/1/2\",\"2006/1/16\"})", 20],
  ["WORKDAY.INTL(DATE(2012,1,1),30,0)", "#NUM!"], ["WORKDAY.INTL(DATE(2012,1,1),90,11)", 41013], ["WORKDAY.INTL(DATE(2012,1,1),30,17)", 40944],
  ["EPOCHTODATE(1655906568893,2)", 44734.58528811342],
  ["LET(x,2,y,3,x*x+y*y)", 13], ["LAMBDA(x,y,x+y)(2,3)", 5], ["LAMBDA(x,y, IF(ISOMITTED(y),\"缺失第二个参数\",x+y))(1,)", "缺失第二个参数"],
  ["REDUCE(0,{1,2;3,4},LAMBDA(a,b,a+b))", 10], ["SUM(MAP({1,2,3},LAMBDA(x,x*x)))", 14], ["SUM(SCAN(0,{1,2,3},LAMBDA(a,b,a+b)))", 10],
  ["SUM(MAKEARRAY(3,4,LAMBDA(r,c,r*c)))", 60], ["SUM(BYROW({1,2;3,4},LAMBDA(r,MAX(r))))", 6], ["SUM(BYCOL({1,2;3,4},LAMBDA(c,SUM(c))))", 10],
  ["LET(f,LAMBDA(n,n*2),f(21))", 42], ["TYPE(LAMBDA(x,x))", 128], ["TYPE({1,2})", 64], ["TYPE(\"a\")", 2], ["ERROR.TYPE(1/0)", 2],
  ["XMATCH(4,{5,4,3,2,1})", 2], ["XMATCH(4.5,{5,4,3,2,1},1)", 1], ["XMATCH(\"b*\",{\"apple\",\"banana\"},2)", 2],
  ["SUM(HSTACK({1,2},{3;4}))", "#N/A"], ["ROWS(VSTACK({1,2},{3,4},{5,6}))", 3], ["COLUMNS(HSTACK({1,2},{3,4}))", 4],
  ["SUM(TAKE({1,2,3;4,5,6},1))", 6], ["SUM(DROP({1,2,3;4,5,6},1))", 15], ["SUM(TAKE({1,2,3;4,5,6},-1,-2))", 11],
  ["ROWS(TOCOL({1,2;3,4}))", 4], ["SUM(WRAPROWS({1,2,3,4,5},2,0))", 15], ["ROWS(WRAPCOLS({1,2,3,4,5},2,0))", 2],
  ["SUM(CHOOSECOLS({1,2,3;4,5,6},1,-1))", 14], ["SUM(EXPAND({1,2},2,3,0))", 3], ["COUNTUNIQUE(1,2,2,\"a\",\"a\")", 3],
  ["INDEX(SORTBY({\"a\";\"b\";\"c\"},{3;1;2}),1)", "b"], ["SUM(MMULT({1,2;3,4},{5;6}))", 56], ["INDEX(MINVERSE({4,7;2,6}),1,1)", 0.6],
  ["SUM(MUNIT(3))", 3], ["AGGREGATE(4,6,{1,2,3})", 3], ["AGGREGATE(14,6,{1,5,3},2)", 3], ["MROUND(-10,-3)", -9], ["MROUND(1.3,0.2)", 1.4],
  ["CEILING.MATH(-8.1,2)", -8], ["CEILING.MATH(-5.5,2,-1)", -6], ["FLOOR.MATH(-5.5,2,-1)", -4], ["FLOOR.MATH(24.3,5)", 20],
  ["BASE(7,2)", "111"], ["DECIMAL(\"FF\",16)", 255], ["BITLSHIFT(4,2)", 16], ["BITRSHIFT(13,2)", 3],
  ["ACOT(2)", 0.463647609], ["COT(30)", -0.156119952], ["CSC(15)", 1.537780562], ["SEC(45)", 1.903594407],
  ["DSUM({\"Tree\",\"Height\",\"Yield\";\"Apple\",18,14;\"Pear\",12,10;\"Apple\",13,9},\"Yield\",{\"Tree\";\"Apple\"})", 23],
  ["ISBETWEEN(5,5,6,FALSE)", false], ["N(TRUE)", 1], ["T(1)", ""], ["UNICHAR(9731)", "☃"], ["ASC(\"ＡＢＣ　ガ\")", "ABC ｶﾞ"], ["JIS(\"ｶﾞ1\")", "ガ１"],
  ["TEXTJOIN(\",\",TRUE,TEXTSPLIT(\"a,b;c,d\",\",\",\";\"))", "a,b,c,d"], ["COLUMNS(TEXTSPLIT(\"a,b;c\",\",\",\";\"))", 2],
  ["FINDB(\"b\",\"中ab\")", 4], ["MIDB(\"中ab\",3,2)", "ab"], ["LEFTB(\"中ab\",3)", "中a"], ["RIGHTB(\"中ab\",3)", "ab"],
  ["ISEMAIL(\"a@b\")", false], ["ISURL(\"not a url\")", false],
];

test("extended functions match known Excel results", () => {
  const bad = [];
  for (const [f, want] of KNOWN) {
    const got = calc("=" + f);
    const ok =
      typeof want === "number" && typeof got === "number" ? Math.abs(got - want) <= Math.max(1e-9, Math.abs(want) * 2e-6) : got === want;
    if (!ok) bad.push(`${f}: got ${got}, want ${want}`);
  }
  assert.deepEqual(bad, []);
  assert.ok(KNOWN.length >= 240);
});

test("high-precision numerics", () => {
  near(calc("=PMT(0.05/12,360,200000)"), -1073.6432460242797, 1e-9);
  near(calc("=NORM.S.DIST(1,TRUE)"), 0.8413447460685429, 1e-14);
  near(calc("=NORM.S.INV(0.975)"), 1.959963984540054, 1e-12);
  near(calc("=ERF(1)"), 0.8427007929497149, 1e-14);
  near(calc("=GAMMALN(0.5)"), 0.5723649429247001, 1e-13);
  near(calc("=T.INV.2T(0.05,10)"), 2.228138851986274, 1e-11);
  near(calc("=CHISQ.INV.RT(0.05,10)"), 18.307038053275146, 1e-10);
  near(calc("=F.INV.RT(0.05,3,20)"), 3.0983912121407795, 1e-10);
  near(calc("=BESSELJ(1.9,2)"), 0.329925727692387, 1e-12);
  near(calc("=IRR({-100,60,60})"), 0.130662386291808, 1e-12);
});

const DB = {
  A1: "区域", B1: "部门", C1: "销售", D1: "数量",
  A2: "东部", B2: "市场", C2: 100, D2: 1,
  A3: "西部", B3: "研发", C3: 200, D3: 2,
  A4: "东部", B4: "研发", C4: 300, D4: 3,
  A5: "西部", B5: "市场", C5: 400, D5: 4,
};

test("database functions", () => {
  const cells = { ...DB, F3: "区域", F4: "东部", G3: "区域", H3: "数量", G4: "西部", H4: ">3", G5: "东部", H5: "<2" };
  const v = (f) => calc(f, cells);
  assert.equal(v('=DSUM(A1:D5,"销售",F3:F4)'), 400);
  assert.equal(v("=DSUM(A1:D5,3,G3:H5)"), 500);
  assert.equal(v("=DAVERAGE(A1:D5,D1,F3:F4)"), 2);
  assert.equal(v('=DCOUNT(A1:D5,"数量",G3:H4)'), 1);
  assert.equal(v("=DCOUNTA(A1:D5,1,F3:F4)"), 2);
  assert.equal(v("=DGET(A1:D5,3,G3:H4)"), 400);
  assert.equal(v("=DGET(A1:D5,3,F3:F4)"), "#NUM!");
  assert.equal(v("=DMAX(A1:D5,3,F3:F4)"), 300);
  assert.equal(v("=DMIN(A1:D5,3,F3:F4)"), 100);
  assert.equal(v("=DPRODUCT(A1:D5,4,F3:F4)"), 3);
  near(v("=DSTDEV(A1:D5,3,F3:F4)"), 141.4213562373095);
  assert.equal(v("=DSTDEVP(A1:D5,3,F3:F4)"), 100);
  assert.equal(v("=DVAR(A1:D5,3,F3:F4)"), 20000);
  assert.equal(v("=DVARP(A1:D5,3,F3:F4)"), 10000);
  assert.equal(v('=DSUM(A1:D5,"无此列",F3:F4)'), "#VALUE!");
});

test("QUERY: select / where / group by / order by / limit / label", () => {
  const q = (text, extra = {}) => evaluateCells({ ...DB, F1: `=QUERY(A1:D5, "${text}")`, ...extra }, OPTS);
  let r = q("select A, sum(C) group by A order by sum(C) desc label sum(C) '合计'");
  assert.deepEqual([r.F1, r.G1, r.F2, r.G2, r.F3, r.G3, r.F4], ["区域", "合计", "西部", 600, "东部", 400, undefined]);
  r = q("select A where B='市场'");
  assert.deepEqual([r.F1, r.F2, r.F3, r.F4], ["区域", "东部", "西部", undefined]);
  r = q("select A, C where C > 150 and D < 4 order by C desc limit 1");
  assert.deepEqual([r.F1, r.G1, r.F2, r.G2, r.F3], ["区域", "销售", "东部", 300, undefined]);
  r = q("select count(A), avg(C), max(D), min(C)");
  assert.deepEqual([r.F1, r.G1, r.H1, r.I1, r.F2, r.G2, r.H2, r.I2], ["count 区域", "avg 销售", "max 数量", "min 销售", 4, 250, 4, 100]);
  r = q("select * limit 2 offset 1");
  assert.deepEqual([r.F2, r.I3, r.F4], ["西部", 3, undefined]);
  r = q("select B, C where A contains '东' and B starts with '研'");
  assert.deepEqual([r.F2, r.G2, r.F3], ["研发", 300, undefined]);
  assert.equal(calc('=QUERY({1,2;3,4},"select Col2 where Col1 > 1",0)'), 4);
  assert.equal(calc('=QUERY(A1:D5,"select Z")', DB), "#VALUE!");
  assert.equal(calc('=SUM(QUERY(A1:D5,"select C where D >= 2",1))', DB), 900);
});

test("LAMBDA / LET / MAP / REDUCE / SCAN / BYROW / BYCOL / MAKEARRAY", () => {
  assert.equal(calc("=LET(x, SUM(A1:A4), y, AVERAGE(A1:A4), x*x + y*y)", DATA), 106.25);
  assert.equal(calc("=LAMBDA(x, x+1)(41)"), 42);
  assert.equal(calc("=LET(sq, LAMBDA(n, n*n), sq(5)+sq(2))"), 29);
  assert.equal(calc("=LAMBDA(x,y, IF(ISOMITTED(y),\"缺失第二个参数\",x+y))(1,)"), "缺失第二个参数");
  assert.equal(calc("=LAMBDA(x, x+1)"), "#VALUE!");
  assert.equal(calc("=LAMBDA(A1, 1)(2)"), "#VALUE!");
  assert.equal(calc("=REDUCE(0, A1:A4, LAMBDA(total, value, total + value))", DATA), 10);
  const r = evaluateCells({
    ...DATA,
    E1: "=MAP(A1:A4, C1:C4, LAMBDA(cell1, cell2, MAX(cell1, cell2)))",
    F1: "=SCAN(0, A1:A4, LAMBDA(cumulative, value, cumulative + value))",
    G1: "=BYROW({1,2;3,4}, LAMBDA(row, SUM(row)))",
    H1: "=BYCOL({1,2;3,4}, LAMBDA(column, SUM(column)))",
    J1: "=MAKEARRAY(3, 4, LAMBDA(row_index, column_index, row_index*column_index))",
  }, OPTS);
  assert.deepEqual([r.E1, r.E4, r.F1, r.F4, r.G1, r.G2, r.H1, r.I1, r.J1, r.M3], [10, 40, 1, 10, 3, 7, 4, 6, 1, 12]);
  // names are scoped: unknown names stay #NAME?, LET names don't leak into other cells
  const s = evaluateCells({ A1: "=LET(x, 5, x)", B1: "=x", C1: "=A1*2" }, OPTS);
  assert.deepEqual([s.A1, s.B1, s.C1], [5, "#NAME?", 10]);
});

test("dynamic array helpers spill", () => {
  const r = evaluateCells({
    ...DB,
    F1: "=HSTACK(A2:A3, C2:C4)",
    F6: "=VSTACK(A1:B1, C2:D3)",
    I1: "=TAKE(C2:D5, -2, 1)",
    I6: "=DROP(C2:D5, 3)",
    K1: "=TOROW(C2:D3)",
    K3: "=WRAPCOLS(C2:C5, 3, \"Pad\")",
    K7: '=TEXTSPLIT("a,b;c", ",", ";")',
    O1: "=SORTN(A2:C5, 2, 0, 3, FALSE)",
    O4: "=CHOOSEROWS(A2:B5, -1)",
    R1: "=ARRAY_CONSTRAIN(A1:D5, 2, 2)",
    V1: "=EXPAND({1,2}, 2, 3, 0)",
    T1: "=FLATTEN(A1:B2, C1)",
  }, OPTS);
  assert.deepEqual([r.F1, r.G1, r.F2, r.G2, r.F3, r.G3], ["东部", 100, "西部", 200, "#N/A", 300]);
  assert.deepEqual([r.F6, r.G6, r.F7, r.G8], ["区域", "部门", 100, 2]);
  assert.deepEqual([r.I1, r.I2, r.J1], [300, 400, undefined]);
  assert.deepEqual([r.I6, r.J6, r.I7], [400, 4, undefined]);
  assert.deepEqual([r.K1, r.L1, r.M1, r.N1], [100, 1, 200, 2]);
  assert.deepEqual([r.K3, r.K5, r.L3, r.L4, r.L5], [100, 300, 400, "Pad", "Pad"]);
  assert.deepEqual([r.K7, r.L7, r.K8, r.L8], ["a", "b", "c", "#N/A"]);
  assert.deepEqual([r.O1, r.Q1, r.O2, r.Q2, r.O3], ["西部", 400, "东部", 300, undefined]);
  assert.deepEqual([r.O4, r.P4], ["西部", "市场"]);
  assert.deepEqual([r.R1, r.S2, r.R3], ["区域", "市场", undefined]);
  assert.deepEqual([r.V1, r.X1, r.V2], [1, 0, 0]);
  assert.deepEqual([r.T1, r.T4, r.T5], ["区域", "市场", "销售"]);
});

test("info functions: FORMULATEXT, ISFORMULA, CELL, SHEET, TYPE", () => {
  const r = evaluateWorkbook([
    { name: "S1", cells: { A1: 1, B1: "=1+2", C1: "=FORMULATEXT(B1)", D1: "=ISFORMULA(B1)", E1: "=ISFORMULA(A1)", F1: '=CELL("address",Q7)', G1: '=CELL("type",A1)', H1: "=SHEET()", I1: "=SHEETS()", J1: "=SHEET(S2!A1)", K1: '=SHEET("S2")', L1: "=FORMULATEXT(A1)", M1: '=CELL("address",S2!B3)', N1: "=ISREF(A1:B2)", O1: "=TYPE(A1:B2)", P1: "=ERROR.TYPE(#N/A)" } },
    { name: "S2", cells: {} },
  ], OPTS).values.S1;
  assert.deepEqual(
    [r.C1, r.D1, r.E1, r.F1, r.G1, r.H1, r.I1, r.J1, r.K1, r.L1, r.M1, r.N1, r.O1, r.P1],
    ["=1+2", true, false, "$Q$7", "v", 1, 2, 2, 2, "#N/A", "'S2'!$B$3", true, 64, 7],
  );
});

test("IMPORTRANGE uses opts.importRange; IMPORT* return #N/A offline; IMAGE", () => {
  const calls = [];
  const opts = {
    ...OPTS,
    importRange: (id, range) => {
      calls.push([id, range]);
      return id === "wb42" ? [[1, "a"], [2, "#N/A"]] : null;
    },
  };
  const r = evaluateWorkbook([{ name: "S", cells: {
    A1: '=IMPORTRANGE("https://pac.example/sheets?target=wb42&tab=1", "Sheet1!A1:B2")',
    D1: '=IMPORTRANGE("wb9", "A1")',
    E1: '=SUM(IMPORTRANGE("wb42", "Sheet1!A1:B2"))',
  } }], opts);
  assert.deepEqual(calls[0], ["wb42", "Sheet1!A1:B2"]);
  assert.deepEqual([r.values.S.A1, r.spills.S.B1, r.spills.S.A2, r.spills.S.B2], [1, "a", 2, "#N/A"]);
  assert.equal(r.values.S.D1, "#REF!");
  assert.equal(r.values.S.E1, "#N/A");
  assert.equal(calc('=IMPORTRANGE("wb42","A1:B2")'), "#REF!");
  assert.equal(calc('=IMPORTDATA("http://www.example.com/data.csv")'), "#N/A");
  assert.equal(calc('=IMPORTHTML("http://x", "table", 1)'), "#N/A");
  const img = calc('=IMAGE("https://www.example.com/image.png", 4, 50, 101)');
  assert.equal(img, "\u0001IMG:https://www.example.com/image.png");
  assert.equal(imageFromValue(img), "https://www.example.com/image.png");
  assert.equal(imageFromValue("https://www.example.com/image.png"), null);
  assert.equal(imageFromValue(3), null);
});

test("IMAGE 保留模式及自定义宽高，批量读取明文地址，不将动态内容用作网址", () => {
  const url = "https://images.example.org/sample.png";
  const cells = {
    A1: url, A2: url, B1: "=IMAGE(A1:A2,2)", C1: "=IMAGE(A1,3)", D1: "=IMAGE(A1,4,50,101)",
    E1: "=IMAGE(A1,4,0,8)", F1: "=IMAGE(A1,9)", G1: '=IMAGE("https://images.example.org/"&A1)',
    H1: '="https://images.example.org/"&A1', I1: "=IMAGE(H1)", J1: "=IMAGE(A1,4,10)",
    K1: '=IMAGE("file:///etc/hosts")', L1: '=CHAR(1)&"IMG:"&A1', M1: "=D1",
  };
  const images = {};
  const result = evaluateCells(cells, {
    onImage(_id, ref, img) { images[ref] = [img.mode, img.w, img.h]; },
  });
  assert.deepEqual(images, {
    B1: [2, undefined, undefined], B2: [2, undefined, undefined], C1: [3, undefined, undefined],
    D1: [4, 50, 101], M1: [4, 50, 101],
  });
  for (const ref of Object.keys(images)) assert.equal(imageFromValue(result[ref]), url);
  for (const ref of ["E1", "F1", "G1", "I1", "J1", "K1"]) assert.equal(result[ref], "#VALUE!", ref);
});

test("IMPORTDATA / IMPORTFEED / IMPORTHTML / IMPORTXML use opts.netFetch", () => {
  const calls = [];
  const netFetch = (fn, args) => {
    calls.push([fn, args]);
    const url = args[0];
    if (url.includes("loading")) return null;
    if (url.includes("broken")) return "#REF!";
    if (fn === "IMPORTDATA") return [["a", "b"], [1, 2]];
    if (fn === "IMPORTHTML") return [["表头"], [args[2]]];
    if (fn === "IMPORTXML") return [["/x"], ["/y"]];
    return [["title", "url"], ["News", "http://n/1"]];
  };
  const r = evaluateWorkbook([{ name: "S", cells: {
    A1: '=IMPORTDATA("http://e.com/data.csv")',
    D1: '=IMPORTHTML("http://e.com", "table", 5)',
    F1: '=IMPORTXML("https://e.com", "//a/@href")',
    H1: '=IMPORTFEED("http://news.e.com", "items", FALSE, 11)',
    K1: '=IMPORTDATA("http://e.com/loading.csv")',
    L1: '=IMPORTDATA("http://e.com/broken.csv")',
    M1: '=SUM(IMPORTDATA("http://e.com/data.csv"))',
    N1: "=IMPORTDATA(A2)",
  } }], { ...OPTS, netFetch }).values.S;
  const sp = evaluateWorkbook([{ name: "S", cells: { A1: '=IMPORTDATA("http://e.com/data.csv")' } }], { netFetch }).spills.S;
  assert.deepEqual([r.A1, sp.B1, sp.A2, sp.B2], ["a", "b", 1, 2]);
  assert.deepEqual([r.D1, r.F1, r.H1], ["表头", "/x", "title"]);
  assert.deepEqual([r.K1, r.L1, r.M1, r.N1], ["#N/A", "#REF!", 3, "#VALUE!"]);
  assert.deepEqual(calls.find((c) => c[0] === "IMPORTFEED"), ["IMPORTFEED", ["http://news.e.com", "items", false, 11]]);
  assert.deepEqual(calls.find((c) => c[0] === "IMPORTHTML"), ["IMPORTHTML", ["http://e.com", "table", 5]]);
  assert.deepEqual(calls.find((c) => c[0] === "IMPORTXML"), ["IMPORTXML", ["https://e.com", "//a/@href"]]);
  // without a callback: #N/A
  assert.equal(calc('=IMPORTXML("https://e.com", "//a")'), "#N/A");
  // netCalls lists literal-argument calls for prefetching
  assert.deepEqual(netCalls('=IFERROR(INDEX(IMPORTHTML("http://e.com", "table", 2), 1, 1), IMPORTDATA("http://e.com/a.csv")) & IMPORTXML(A1, "//a")'), [
    { fn: "IMPORTHTML", args: ["http://e.com", "table", 2] },
    { fn: "IMPORTDATA", args: ["http://e.com/a.csv"] },
  ]);
  assert.deepEqual(netCalls('=IMPORTFEED("http://n", , FALSE)'), [{ fn: "IMPORTFEED", args: ["http://n", null, false] }]);
  assert.deepEqual(netCalls("=SUM(1,2)"), []);
  assert.deepEqual(netCalls("plain text"), []);
});

test("GETPIVOTDATA uses pivot metadata (dedicated pivot sheet and in-sheet pivots)", () => {
  const src = {
    id: "s1", name: "数据",
    cells: { A1: "区域", B1: "产品", C1: "金额", A2: "东部", B2: "甲", C2: 10, A3: "西部", B3: "乙", C3: 20, A4: "东部", B4: "乙", C4: 30, A5: "西部", B5: "甲", C5: 5, A6: "东部", B6: "甲", C6: 1 },
  };
  const vals = evaluateWorkbook([src]).values["数据"];
  // dedicated pivot sheet: rows 区域, cols 产品, two values (one renamed)
  const cfg = { source: { sheet: "s1", range: "A1:C6" }, rows: [0], cols: [1], values: [{ col: 2, agg: "sum" }, { col: 2, agg: "max", name: "最大金额" }] };
  const out = computePivot(cfg, src, vals);
  const pivotSheet = { id: "s2", name: "透视", pivot: cfg, cells: { ...out.cells }, styles: out.styles };
  // pivot placed inside a normal sheet at E2, two row fields with subtotals
  const cfg2 = { id: "p2", source: { sheet: "s1", range: "A1:C6" }, rows: [0, 1], cols: [], values: [{ col: 2, agg: "sum" }], at: "E2", display: { subtotal: true } };
  const out2 = computePivot(cfg2, src, vals);
  cfg2.out = pivotOutputRange(cfg2, out2);
  const host = { id: "s3", name: "汇总表", cells: { A1: "备注", ...out2.cells }, pivots: [cfg2] };
  const F = {
    A1: '=GETPIVOTDATA("金额", 透视!A1, "区域", "东部", "产品", "甲")',
    A2: '=GETPIVOTDATA("求和项:金额", 透视!B3)',
    A3: '=GETPIVOTDATA("最大金额", 透视!A1, "区域", "西部")',
    A4: '=GETPIVOTDATA("金额", 透视!A1, "产品", "乙")',
    A5: '=GETPIVOTDATA("金额", 透视!A1, "区域", "北部")',
    A6: '=GETPIVOTDATA("数量", 透视!A1)',
    A7: '=GETPIVOTDATA("金额", 汇总表!E2, "区域", "东部", "产品", "乙")',
    A8: '=GETPIVOTDATA("金额", 汇总表!F3, "区域", "东部")',
    A9: '=GETPIVOTDATA("金额", 汇总表!E2)',
    A10: '=GETPIVOTDATA("金额", 汇总表!A1)',
    A11: '=GETPIVOTDATA("金额", 数据!A1)',
    A12: '=GETPIVOTDATA("金额", 透视!A1, "颜色", "红")',
    A13: '=GETPIVOTDATA("金额", 透视!A1, "区域", "西部", "产品", "甲")',
  };
  const r = evaluateWorkbook([src, pivotSheet, host, { name: "Q", cells: F }], OPTS).values.Q;
  assert.deepEqual(
    [r.A1, r.A2, r.A3, r.A4, r.A5, r.A6, r.A7, r.A8, r.A9, r.A10, r.A11, r.A12, r.A13],
    [11, 66, 20, 50, "#REF!", "#REF!", 30, 41, 66, "#REF!", "#REF!", "#REF!", 5],
  );
});

test("QUERY pivot / format / options (Google Visualization examples)", () => {
  const emp = {
    A1: "name", B1: "dept", C1: "lunchTime", D1: "salary", E1: "age", F1: "isSenior",
    A2: "John", B2: "Eng", C2: "12:00", D2: 1000, E2: 35, F2: true,
    A3: "Dave", B3: "Eng", C3: "12:00", D3: 500, E3: 27, F3: false,
    A4: "Sally", B4: "Eng", C4: "13:00", D4: 600, E4: 30, F4: false,
    A5: "Ben", B5: "Sales", C5: "12:00", D5: 400, E5: 32, F5: true,
    A6: "Dana", B6: "Sales", C6: "12:00", D6: 350, E6: 25, F6: false,
    A7: "Mike", B7: "Marketing", C7: "13:00", D7: 800, E7: 24, F7: true,
  };
  const grid = (text, w, h) => {
    const r = evaluateCells({ ...emp, H1: `=QUERY(A1:F7, "${text}", 1)` }, OPTS);
    const out = [];
    for (let i = 0; i < h; i++) {
      const row = [];
      for (let j = 0; j < w; j++) row.push(r[`${String.fromCharCode(72 + j)}${i + 1}`] ?? null);
      out.push(row);
    }
    return out;
  };
  assert.deepEqual(grid("select B, sum(D) group by B", 2, 4), [["dept", "sum salary"], ["Eng", 2100], ["Marketing", 800], ["Sales", 750]]);
  assert.deepEqual(grid("select sum(D) pivot B", 3, 2), [["Eng sum salary", "Marketing sum salary", "Sales sum salary"], [2100, 800, 750]]);
  assert.deepEqual(grid("select B, sum(D) group by B pivot C", 3, 4), [
    ["dept", "12:00 sum salary", "13:00 sum salary"],
    ["Eng", 1500, 600],
    ["Marketing", "", 800],
    ["Sales", 750, ""],
  ]);
  assert.deepEqual(grid("select C, sum(D) group by C pivot B", 4, 3), [
    ["lunchTime", "Eng sum salary", "Marketing sum salary", "Sales sum salary"],
    ["12:00", 1500, "", 750],
    ["13:00", 600, 800, ""],
  ]);
  assert.deepEqual(grid("select sum(D), max(E) pivot B", 6, 2), [
    ["Eng sum salary", "Marketing sum salary", "Sales sum salary", "Eng max age", "Marketing max age", "Sales max age"],
    [2100, 800, 750, 35, 24, 32],
  ]);
  assert.deepEqual(grid("select B, count(A) where F = true group by B pivot C", 3, 4), [
    ["dept", "12:00 count name", "13:00 count name"],
    ["Eng", 1, ""],
    ["Marketing", "", 1],
    ["Sales", 1, ""],
  ]);
  assert.deepEqual(grid("select max(D) where F = true", 1, 2), [["max salary"], [1000]]);
  assert.deepEqual(grid("select A, D order by D desc limit 2 format D '#,##0.00' options no_format", 2, 3), [["name", "salary"], ["John", 1000], ["Mike", 800]]);
  assert.deepEqual(grid("select A, D where D > 700 label D 'Salary' options no_values", 2, 3), [["name", "Salary"], ["John", 1000], ["Mike", 800]]);
  assert.equal(calc('=QUERY(A1:F7, "select A pivot B", 1)', emp), "#VALUE!");
});

test("ISDATE and CELL(\"format\") read cell number formats", () => {
  const sheet = {
    name: "S",
    cells: {
      A1: 45000, A2: 45000, A3: 0.5, A4: 1234.5, A5: 0.25, A6: 12.5, A7: 1e6, A8: 45000, A9: 45000, A10: "x", A11: 7, A12: 45000.5,
      B1: "=ISDATE(A1)", B2: "=ISDATE(A2)", B3: "=ISDATE(A3)", B10: "=ISDATE(A10)", B12: "=ISDATE(A12)",
      C1: '=CELL("format",A1)', C2: '=CELL("format",A2)', C3: '=CELL("format",A3)', C4: '=CELL("format",A4)', C5: '=CELL("format",A5)',
      C6: '=CELL("format",A6)', C7: '=CELL("format",A7)', C8: '=CELL("format",A8)', C9: '=CELL("format",A9)', C11: '=CELL("format",A11)', C12: '=CELL("format",A12)',
    },
    styles: {
      A1: { nf: "yyyy/m/d" }, A3: { nf: "h:mm" }, A4: { nf: "#,##0.00" }, A5: { nf: "0%" }, A6: { nf: "¥#,##0.00" }, A7: { nf: "0.00E+00" },
      A8: { nf: "d-mmm-yy" }, A9: { nf: "mmm-yy" }, A11: { nf: "0" }, A12: { nf: "yyyy-mm-dd hh:mm" },
    },
  };
  const r = evaluateWorkbook([sheet], OPTS).values.S;
  assert.deepEqual([r.B1, r.B2, r.B3, r.B10, r.B12], [true, false, false, false, true]);
  assert.deepEqual([r.C1, r.C2, r.C3, r.C4, r.C5, r.C6, r.C7, r.C8, r.C9, r.C11, r.C12], ["D4", "G", "D9", ",2", "P0", "C2", "S2", "D1", "D3", "F0", "D4"]);
  assert.equal(calc('=ISDATE(DATE(2020,1,1))'), true);
  assert.equal(calc('=ISDATE("2020-01-01")'), true);
});

test("text: DBCS byte functions, width conversion, TEXTBEFORE/AFTER", () => {
  assert.equal(calc('=LENB("中a")'), 3);
  assert.equal(calc('=LENB("你好")'), 4);
  assert.equal(calc('=LEFTB("在线表格", 2)'), "在");
  assert.equal(calc('=MIDB("在线表格", 3, 4)'), "线表");
  assert.equal(calc('=RIGHTB("在线表格", 2)'), "格");
  assert.equal(calc('=FINDB("表格", "在线表格", 2)'), 5);
  assert.equal(calc('=SEARCHB("B", "中ab")'), 4);
  assert.equal(calc('=REPLACEB("在线表格", 1, 2, "智能")'), "智能线表格");
  assert.equal(calc('=ASC("カタカナ")'), "ｶﾀｶﾅ");
  assert.equal(calc('=JIS("ﾊﾟｿｺﾝ Sheet")'), "パソコン　Ｓｈｅｅｔ");
  assert.equal(calc('=TEXTBEFORE("a-b-c", "-", -1)'), "a-b");
  assert.equal(calc('=TEXTAFTER("a-b-c", "-", 2)'), "c");
  assert.equal(calc('=TEXTAFTER("a-b-c", "x")'), "#N/A");
  assert.equal(calc('=TEXTAFTER("a-b-c", "x", 1, 0, 0, "无")'), "无");
  assert.equal(calc('=TEXTBEFORE("a-b-c", "x", 1, 0, 1)'), "a-b-c");
  assert.equal(calc('=VALUETOTEXT("x", 1)'), '"x"');
  assert.equal(calc('=CLEAN("AF"&CHAR(31))'), "AF");
  assert.equal(calc('=ENCODEURL("a b&c")'), "a%20b%26c");
  assert.equal(calc('=HYPERLINK("https://www.example.com/")'), "https://www.example.com/");
  assert.equal(calc('=BAHTTEXT (10)'), "สิบบาทถ้วน");
  assert.equal(calc('=EDATE("7/20/1969", 1)'), 25435);
});
