import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTemplate, templateMessages, templatePreviews, TEMPLATES } from "../src/server/templates.js";
import { evaluateWorkbook } from "../src/shared/formula.js";

const locales = ["de", "en", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"];

test("translated previews, created workbooks, dropdowns and cross-sheet formulas agree", () => {
  for (const locale of locales) {
    const ui = templateMessages(locale);
    for (const phone of [true, false]) {
      const previews = templatePreviews(phone, locale);
      for (const template of TEMPLATES) {
        const example = previews.find((t) => t.id === template.id);
        assert.equal(example.title, ui(template.title), locale);
        const created = buildTemplate(template, phone, ui);
        assert.deepEqual(created, example.preview, locale);
        assert.notEqual(created[0], example.preview[0]);
      }
      const [ledger, summary] = previews.find((t) => t.id === "budget").preview;
      const totals = evaluateWorkbook([ledger, summary]).values[summary.name];
      assert.equal(totals.B2, 18230.4, locale);
      assert.equal(totals.B3, 5105.5, locale);
      assert.equal(totals.B4.toFixed(2), "13124.90", locale);
      const [project] = previews.find((t) => t.id === "project").preview;
      const status = project.validations.find((rule) => rule.range === "D2:D200").rule.options;
      assert.ok(status.some(({ value }) => value === project.cells.D2), locale);
    }
  }
  assert.equal(new Set(locales.map((l) => templateMessages(l)("未命名表格"))).size, locales.length);
  assert.equal(templateMessages()("未命名表格"), "未命名表格");
  assert.equal(templateMessages("../../invalid"), templateMessages("en"));
});
