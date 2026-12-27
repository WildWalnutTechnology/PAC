// 单独运行，避免将硬件和系统负载造成的耗时波动当成功能回归。
import assert from "node:assert/strict";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { evaluateWorkbook } from "../src/shared/formula.js";

const rows = 20_000, queries = 50, rounds = 5;
const engines = [{ name: "当前版本", run: evaluateWorkbook }];
if (process.argv[2]) {
  const path = resolve(process.argv[2], "src/shared/formula.js");
  const baseline = await import(pathToFileURL(path).href);
  engines.unshift({ name: "对照版本", run: baseline.evaluateWorkbook });
}

const data = { name: "数据", cells: {} };
for (let i = 1; i <= rows; i++) {
  data.cells["A" + i] = i * 3;
  data.cells["B" + i] = i * 7;
  data.cells["C" + i] = "名称" + i;
}
const cases = {
  "XLOOKUP 二分": (key) => `=XLOOKUP(${key},数据!A:A,数据!B:B,,0,2)`,
  "XLOOKUP 精确": (key) => `=XLOOKUP(${key},数据!A:A,数据!B:B)`,
  "VLOOKUP 精确": (key) => `=VLOOKUP(${key},数据!A:C,2,0)`,
  "XMATCH 二分": (key) => `=XMATCH(${key},数据!A:A,0,2)*7`,
  "MATCH 精确": (key) => `=MATCH(${key},数据!A:A,0)*7`,
};

console.log({ node: process.version, cpu: cpus()[0]?.model, rows, queries, rounds, gc: !!globalThis.gc });
for (const [label, formula] of Object.entries(cases)) {
  const target = { name: "查找", cells: {} };
  const expected = {};
  for (let i = 1; i <= queries; i++) {
    const row = (i * 11213) % rows + 1;
    target.cells["A" + i] = formula(row * 3);
    expected["A" + i] = row * 7;
  }
  const results = engines.map((engine) => ({ ...engine, samples: [] }));
  for (let round = 0; round <= rounds; round++) {
    // 首轮预热。后续轮次交替顺序，计时只覆盖整份工作簿重算。
    for (const engine of round % 2 ? [...results].reverse() : results) {
      globalThis.gc?.();
      const start = performance.now();
      const { values } = engine.run([data, target]);
      const elapsed = performance.now() - start;
      assert.deepEqual(values.查找, expected, engine.name + " " + label);
      if (round) engine.samples.push(Number(elapsed.toFixed(1)));
    }
  }
  for (const { name, samples } of results) {
    const median = [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)];
    console.log(label, name, { medianMs: median, samples });
  }
}
