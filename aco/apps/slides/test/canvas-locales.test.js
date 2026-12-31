import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { appTranslator } from "@t3tools/pac-app-sdk/locale";
import english from "../public/locale-en.js";

const directory = new URL("../scripts/canvas/", import.meta.url);
const read = (name) => JSON.parse(readFileSync(new URL(name, directory), "utf8"));
const locales = ["de", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"];
const slots = (text) => (text.match(/\{\d+\}/g) ?? []).sort();
const shared = [
  "开始",
  "插入",
  "绘图",
  "设计",
  "切换",
  "动画",
  "幻灯片放映",
  "录制",
  "审阅",
  "视图",
  "撤销",
  "重做",
  "保存",
  "关闭",
  "演讲者视图",
  "图表",
  "柱形图",
  "条形图",
  "饼图",
];
const groups = [
  ["Bring to Front", "Bring Forward", "Send to Back", "Send Backward"],
  ["Align Top", "Align Middle", "Align Bottom", "Align Center", "Align Left", "Align Right"],
  ["Left Tab", "Center Tab", "Right Tab", "Decimal Tab"],
  ["Diagram", "Chart"],
  ["Undo", "Redo"],
  ["Copy", "Cut", "Paste"],
  ["Go back", "Go forward"],
  ["Click to add title", "Click to add subtitle", "Click to add text"],
  ["Look up", "starter:Look up"],
  ["Briefing", "Lesson", "Pitch", "Field Notes", "Quarterly", "Evening Talk"],
];
const keys = Object.keys(read("locales/zh.json")).sort();
const required = new Set(["A browser with WebGPU or WebGL2 is required.", "— Edited"]);
for (const key of Object.keys(read("presenter.json"))) required.add(key);
for (const sites of Object.values(read("sites.json"))) {
  for (const [, ...literals] of sites) {
    for (const text of literals) required.add(text.trim().replace(/\s+/g, " "));
  }
}
for (const sites of Object.values(read("expressions.json"))) {
  for (const [, after] of sites) {
    for (const [, quoted] of after.matchAll(/pac_(?:label|format)\(("(?:[^"\\]|\\.)*")/g)) {
      required.add(JSON.parse(quoted));
    }
  }
}
for (const [, ...literals] of read("sample.json")) {
  for (const text of literals) {
    for (const line of text.split("\n")) if (line.trim()) required.add(line.trimStart());
  }
}

test("the canvas covers all non-English shells, pinned labels and sample content", () => {
  const files = readdirSync(new URL("locales/", directory)).filter((name) => name.endsWith(".json"));
  assert.deepEqual(files.sort(), locales.map((locale) => locale + ".json"));
  const available = new Set(keys);
  for (const key of required) assert.ok(available.has(key), key);
});

for (const locale of locales) {
  test(locale + " uses the same commands in the shell and canvas and preserves fields", async () => {
    const messages = locale === "zh" ? {} : (await import("../public/locale-" + locale + ".js")).default;
    const ui = appTranslator(messages);
    const labels = read("locales/" + locale + ".json");
    assert.deepEqual(Object.keys(labels).sort(), keys);
    for (const [key, value] of Object.entries(labels)) {
      assert.ok(value.trim(), key);
      assert.doesNotMatch(value.replace(/\{\d+\}/g, ""), /[\r\n{}\uFFFD]/, key);
      assert.deepEqual(slots(value), slots(key), key);
    }
    for (const key of shared) {
      const id = english[key].replace(/ Chart$/, " chart");
      assert.equal(labels[id], ui(key), key);
    }
    for (const group of groups) {
      const names = group.map((key) => labels[key]);
      assert.ok(names.every(Boolean), group.join(", "));
      assert.equal(new Set(names).size, group.length, names.join(", "));
    }
    assert.ok(labels["Presenter popup was blocked. Use Open presenter window to retry."].includes(labels["Open presenter window"]));
    assert.ok(labels["File › {0} needs an open presentation"].includes(labels.File));
    for (const key of ["Click to add title", "Weekly briefing", "Northern Lights", "Click to edit Master text styles"]) {
      assert.notEqual(labels[key], key);
    }
  });
}
