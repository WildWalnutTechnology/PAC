import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatValue, formatCell, parseInput, dateToSerial, serialToDate, isDateFormat, NUMBER_FORMATS, adjustDecimals,
} from "../src/shared/format.js";

const NOW = { now: new Date(2026, 10, 28) };

test("serials: 1900 system with leap-year bug, UTC based", () => {
  assert.equal(dateToSerial(new Date(Date.UTC(2025, 0, 1))), 45658);
  assert.equal(dateToSerial(new Date(Date.UTC(1900, 0, 1))), 1);
  assert.equal(dateToSerial(new Date(Date.UTC(1900, 1, 28))), 59);
  assert.equal(dateToSerial(new Date(Date.UTC(1900, 2, 1))), 61);
  assert.equal(dateToSerial(new Date(Date.UTC(2025, 0, 1, 12))), 45658.5);
  assert.equal(serialToDate(45658).toISOString(), "2025-01-01T00:00:00.000Z");
  assert.equal(serialToDate(45658.75).toISOString(), "2025-01-01T18:00:00.000Z");
  assert.equal(serialToDate(1).toISOString(), "1900-01-01T00:00:00.000Z");
  for (const s of [1, 59, 61, 40000, 45658.25, 73050]) assert.equal(dateToSerial(serialToDate(s)), s);
});

test("General format", () => {
  assert.equal(formatValue(0), "0");
  assert.equal(formatValue(1234.5), "1234.5");
  assert.equal(formatValue(-3), "-3");
  assert.equal(formatValue(0.1 + 0.2), "0.3");
  assert.equal(formatValue(1 / 3), "0.333333333");
  assert.equal(formatValue(Math.PI), "3.141592654");
  assert.equal(formatValue(12345678901), "12345678901");
  assert.equal(formatValue(1.23e15), "1.23E+15");
  assert.equal(formatValue(123456789012), "1.23457E+11");
  assert.equal(formatValue(0.0000012), "1.2E-06");
  assert.equal(formatValue(5, "General"), "5");
  assert.equal(formatValue(5, "@"), "5");
});

test("non-number values", () => {
  assert.equal(formatValue(true), "TRUE");
  assert.equal(formatValue(false, "0.00"), "FALSE");
  assert.equal(formatValue(null), "");
  assert.equal(formatValue("#DIV/0!", "0.00"), "#DIV/0!");
  assert.equal(formatValue("abc", "0.00"), "abc");
  assert.equal(formatValue("abc", "@"), "abc");
  assert.equal(formatValue("abc", '0;-0;0;"名称："@'), "名称：abc");
});

test("number patterns", () => {
  const cases = [
    [1234.567, "0", "1235"],
    [1234.567, "0.00", "1234.57"],
    [1234.567, "#,##0", "1,235"],
    [1234.567, "#,##0.00", "1,234.57"],
    [1234567.891, "#,##0.00", "1,234,567.89"],
    [-1234.5, "#,##0.00", "-1,234.50"],
    [0.5, "#,##0.00", "0.50"],
    [0.256, "0%", "26%"],
    [0.256, "0.00%", "25.60%"],
    [1234.5, "0.00E+00", "1.23E+03"],
    [0.000123, "0.00E+00", "1.23E-04"],
    [0, "0.00E+00", "0.00E+00"],
    [1234.5, "¥#,##0.00", "¥1,234.50"],
    [-1234.5, "¥#,##0.00", "-¥1,234.50"],
    [1234.5, "$#,##0.00", "$1,234.50"],
    [1234.5, "#,##0.00 元", "1,234.50 元"],
    [1234.5, '#,##0.00"元"', "1,234.50元"],
    [-5, "#,##0;-#,##0;0", "-5"],
    [-5, "#,##0;(#,##0)", "(5)"],
    [0, '#,##0;-#,##0;"零"', "零"],
    [5, "#.##", "5."],
    [1.005, "0.00", "1.01"],
    [123, "000000", "000123"],
    [1234567, "#,##0,", "1,235"],
    [5.5, "0.0#", "5.5"],
    [5.567, "0.0#", "5.57"],
    [7, "0 件", "7 件"],
  ];
  for (const [v, nf, want] of cases) assert.equal(formatValue(v, nf), want, `${v} ${nf}`);
});

test("colour sections", () => {
  assert.deepEqual(formatCell(-5, "0;[Red]-0"), { text: "-5", color: "#d83931" });
  assert.deepEqual(formatCell(5, "0;[Red]-0"), { text: "5", color: undefined });
  assert.deepEqual(formatCell(-5, "[Red]0"), { text: "-5", color: "#d83931" });
  assert.equal(formatCell(150, '[>100][Green]"高";"低"').text, "高");
  assert.equal(formatCell(150, '[>100][Green]"高";"低"').color, "#2ea121");
  assert.equal(formatCell(50, '[>100][Green]"高";"低"').text, "低");
});

test("date and time patterns", () => {
  const dt = 46354 + (14 * 3600 + 5 * 60 + 9) / 86400; // 2026-11-28 14:05:09 (Saturday)
  const cases = [
    ["yyyy/m/d", "2026/11/28"],
    ["yyyy/mm/dd", "2026/11/28"],
    ["yyyy-mm-dd", "2026-11-28"],
    ["yyyy年m月d日", "2026年11月28日"],
    ["m月d日", "11月28日"],
    ["hh:mm", "14:05"],
    ["hh:mm:ss", "14:05:09"],
    ["h:mm", "14:05"],
    ["yyyy/mm/dd hh:mm", "2026/11/28 14:05"],
    ["h:mm AM/PM", "2:05 PM"],
    ["dddd", "星期六"],
    ["ddd", "周六"],
    ["yy/m/d", "26/11/28"],
    ["mmm", "11月"],
    ["yyyy年m月d日 dddd", "2026年11月28日 星期六"],
  ];
  for (const [nf, want] of cases) assert.equal(formatValue(dt, nf), want, nf);
  assert.equal(formatValue(45658, "yyyy/mm/dd"), "2025/01/01");
  assert.equal(formatValue(45658, "m/d"), "1/1");
  assert.equal(formatValue(0.5, "h:mm AM/PM"), "12:00 PM");
  assert.equal(formatValue(0, "h:mm AM/PM"), "12:00 AM");
  assert.equal(formatValue(1.25, "[h]:mm"), "30:00");
  assert.equal(formatValue(2.5 / 24, "[h]:mm:ss"), "2:30:00");
  assert.equal(formatValue(0.99999999, "hh:mm:ss"), "00:00:00");
  assert.equal(formatValue(45658.99999999, "yyyy/mm/dd hh:mm"), "2025/01/02 00:00");
  assert.equal(formatValue(0.5 + 0.25 / 86400, "hh:mm:ss.00"), "12:00:00.25");
  assert.ok(formatValue(-1, "yyyy/mm/dd").startsWith("#"));
});

test("isDateFormat", () => {
  assert.equal(isDateFormat("yyyy/mm/dd"), true);
  assert.equal(isDateFormat("hh:mm"), true);
  assert.equal(isDateFormat("[h]:mm"), true);
  assert.equal(isDateFormat("#,##0.00"), false);
  assert.equal(isDateFormat('0.00 "days"'), false);
  assert.equal(isDateFormat(undefined), false);
  assert.equal(isDateFormat("@"), false);
});

test("parseInput", () => {
  const cases = [
    ["", { value: null }],
    ["'0012", { value: "0012" }],
    ["'=1+1", { value: "=1+1" }],
    ["=SUM(A1:A3)", { value: "=SUM(A1:A3)" }],
    ["12%", { value: 0.12, nf: "0%" }],
    ["12.5%", { value: 0.125, nf: "0.0%" }],
    ["1,234.5", { value: 1234.5, nf: "#,##0.0" }],
    ["1,234", { value: 1234, nf: "#,##0" }],
    ["-1,234.56", { value: -1234.56, nf: "#,##0.00" }],
    ["¥1,200", { value: 1200, nf: "¥#,##0" }],
    ["￥5.5", { value: 5.5, nf: "¥#,##0.00" }],
    ["$3.5", { value: 3.5, nf: "$#,##0.00" }],
    ["-$3", { value: -3, nf: "$#,##0" }],
    ["2026/11/28", { value: 46354, nf: "yyyy/m/d" }],
    ["2026/01/05", { value: 46027, nf: "yyyy/mm/dd" }],
    ["2026-11-28", { value: 46354, nf: "yyyy-mm-dd" }],
    ["2026年11月28日", { value: 46354, nf: "yyyy年m月d日" }],
    ["11/28", { value: 46354, nf: "m/d" }],
    ["11月28日", { value: 46354, nf: "m月d日" }],
    ["14:30", { value: 14.5 / 24, nf: "hh:mm" }],
    ["14:30:15", { value: (14 * 3600 + 30 * 60 + 15) / 86400, nf: "hh:mm:ss" }],
    ["2:30 PM", { value: 14.5 / 24, nf: "h:mm AM/PM" }],
    ["2026/11/28 14:30", { value: 46354 + 14.5 / 24, nf: "yyyy/m/d hh:mm" }],
    ["TRUE", { value: true }],
    ["false", { value: false }],
    ["-3", { value: -3 }],
    ["1e5", { value: 100000 }],
    ["3.25", { value: 3.25 }],
    ["007", { value: 7 }],
    ["110101199001011234", { value: "110101199001011234" }],
    ["1234567890123456", { value: "1234567890123456" }],
    ["123456789012345", { value: 123456789012345 }],
    ["2026/13/01", { value: "2026/13/01" }],
    ["2026/2/30", { value: "2026/2/30" }],
    ["25:61", { value: "25:61" }],
    ["hello", { value: "hello" }],
    ["  42  ", { value: 42 }],
    ["   ", { value: "   " }],
  ];
  for (const [input, want] of cases) assert.deepEqual(parseInput(input, NOW), want, input);
  assert.deepEqual(parseInput(5), { value: 5 });
});

test("NUMBER_FORMATS presets", () => {
  const ids = new Set(NUMBER_FORMATS.map((f) => f.id));
  assert.equal(ids.size, NUMBER_FORMATS.length);
  const nfs = NUMBER_FORMATS.map((f) => f.nf);
  for (const nf of ["General", "@", "#,##0.00", "0", "0%", "0.00%", "0.00E+00", "¥#,##0.00", "$#,##0.00", "yyyy/mm/dd", "yyyy-mm-dd", "yyyy年m月d日", "m月d日", "hh:mm", "hh:mm:ss", "yyyy/mm/dd hh:mm"])
    assert.ok(nfs.includes(nf), nf);
  for (const f of NUMBER_FORMATS) {
    assert.ok(f.label && typeof f.example === "string" && f.example.length > 0, f.id);
  }
  assert.equal(NUMBER_FORMATS.find((f) => f.nf === "¥#,##0.00").example, "¥1,234.50");
  assert.equal(NUMBER_FORMATS.find((f) => f.nf === "yyyy年m月d日").example, "2026年11月28日");
});

test("adjustDecimals", () => {
  assert.equal(adjustDecimals("#,##0.00", 1), "#,##0.000");
  assert.equal(adjustDecimals("#,##0.00", -1), "#,##0.0");
  assert.equal(adjustDecimals("#,##0.00", -2), "#,##0");
  assert.equal(adjustDecimals("#,##0", -1), "#,##0");
  assert.equal(adjustDecimals("0", 2), "0.00");
  assert.equal(adjustDecimals("0%", 1), "0.0%");
  assert.equal(adjustDecimals("0.00%", -2), "0%");
  assert.equal(adjustDecimals("0.00E+00", 1), "0.000E+00");
  assert.equal(adjustDecimals("¥#,##0.00", 1), "¥#,##0.000");
  assert.equal(adjustDecimals("#,##0.00 元", -1), "#,##0.0 元");
  assert.equal(adjustDecimals("#,##0;[Red]-#,##0", 1), "#,##0.0;[Red]-#,##0.0");
  assert.equal(adjustDecimals(undefined, 1, 3.14), "0.000");
  assert.equal(adjustDecimals("General", -1, 3.14), "0.0");
  assert.equal(adjustDecimals(undefined, 1, 7), "0.0");
  assert.equal(adjustDecimals(undefined, -1, 7), "0");
  assert.equal(adjustDecimals(undefined, 1, "text"), undefined);
  assert.equal(adjustDecimals("yyyy/mm/dd", 1), "yyyy/mm/dd");
  assert.equal(adjustDecimals("@", 1), "@");
});
