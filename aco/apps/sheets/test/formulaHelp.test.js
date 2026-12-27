import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { activeParameter, functionHelp } from "../src/client/functionHelp.js";
import { FUNCTION_INFO } from "../src/shared/formula.js";

test("formula hints translate entire labels without splitting mixed text or translated commas", () => {
  const fn = FUNCTION_INFO.find((item) => item.name === "IF");
  const labels = new Map([
    ["逻辑表达式", "test"],
    ["为 TRUE 时的返回值", "value if TRUE, including zero"],
    ["为 FALSE 时的返回值", "value if FALSE"],
  ]);
  const info = functionHelp(fn, (key) => labels.get(key) ?? key);
  assert.deepEqual(info.args, ["test", "[value if TRUE, including zero]", "[value if FALSE]"]);
  assert.equal(info.syntax, "IF(test, [value if TRUE, including zero], [value if FALSE])");
  assert.equal(info.name, "IF");
  assert.equal(fn.syntax.includes("逻辑表达式"), true);
});

test("every language covers the function catalog without changing names, argument positions or optional groups", () => {
  const structure = (value) => value.replace(/[^\[\]|]/g, "");
  for (const locale of ["de", "en", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"]) {
    const messages = locale === "zh" ? null :
      JSON.parse(readFileSync(new URL("../src/shared/locales/" + locale + ".json", import.meta.url), "utf8"));
    for (const fn of FUNCTION_INFO) {
      const context = locale + " " + fn.name;
      const ui = (key) => {
        if (!messages) return key;
        assert.ok(Object.hasOwn(messages, key) && messages[key].trim(), context + " — " + key);
        return messages[key];
      };
      ui(fn.category);
      ui(fn.category + "函数");
      const info = functionHelp(fn, ui);
      assert.equal(info.name, fn.name);
      assert.equal(info.category, fn.category);
      const args = fn.syntax.slice(fn.name.length + 1, -1);
      assert.equal(info.args.length, args ? args.split(",").length : 0, context);
      assert.equal(structure(info.syntax), structure(fn.syntax), context);
      if (locale !== "zh" && locale !== "ja") assert.doesNotMatch(info.syntax, /\p{Script=Han}/u, context);
    }
  }
});


test("required trailing arguments remain highlighted when optional groups are omitted", () => {
  const args = (name) => functionHelp(FUNCTION_INFO.find((fn) => fn.name === name), (key) => key).args;
  const letArgs = args("LET");
  assert.equal(letArgs[activeParameter(letArgs, 2, false)], "使用 LET 名称的公式");
  assert.equal(letArgs[activeParameter(letArgs, 2, true)], "[名称2");
  assert.equal(letArgs[activeParameter(letArgs, 4, false)], "使用 LET 名称的公式");
  assert.equal(activeParameter(args("MAP"), 1, false), 3);
  assert.equal(activeParameter(args("MAP"), 1, true), 1);
  assert.equal(activeParameter(args("SUM"), 20, false), 2);
});
